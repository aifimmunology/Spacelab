#!/usr/bin/env python3
"""
merge_celldive_afi.py

Merge a set of single-channel CellDIVE OME-TIFFs (described by an Aperio .afi
ImageList) into ONE pyramidal OME-TIFF, then convert that to a pyramidal
OME-Zarr with bioformats2raw and inject viewer metadata (.zattrs / omero block)
plus a composite QC thumbnail.

Channel ORDER and channel NAMES come from the .afi <ImageList>, e.g.:

    <ImageList xmlns:i="http://www.w3.org/2001/XMLSchema-instance">
      <Image>
        <ChannelName>DAPI_AF_R01</ChannelName>
        <Path>MS00001410_1.0.1_R000_DAPI_AF_F.ome.tif</Path>
      </Image>
      ...
    </ImageList>

<Path> entries are resolved relative to the .afi's own directory. If you also
pass explicit --files, each .afi entry is matched to a provided file by
basename (so the files can live anywhere); the .afi still dictates order/names.

Usage
-----
    python merge_celldive_afi.py --afi CellDIVE_MS00001410_R0.afi --output-dir ./out
    python merge_celldive_afi.py --afi run.afi --output-dir ./out --no-zarr
    python merge_celldive_afi.py --afi run.afi --output-dir ./out \
        --files /data/a.ome.tif /data/b.ome.tif ...

Memory note: peak RAM is ~one full-resolution channel plane at a time (the same
budget your XOA-3 path uses). Pyramid sub-resolutions are staged to disk via
np.memmap, so they don't add to peak RAM either.
"""

import argparse
import glob
import json
import logging
import os
import shutil
import subprocess
import xml.etree.ElementTree as ET

import numpy as np
import tifffile

from assistant_metadata import write_assistant_metadata

try:
    import cv2
    _HAVE_CV2 = True
except Exception:
    _HAVE_CV2 = False

try:
    from PIL import Image
    _HAVE_PIL = True
except Exception:
    _HAVE_PIL = False


logging.basicConfig(level=logging.INFO,
                    format="%(asctime)s  %(levelname)s  %(message)s")
logger = logging.getLogger("celldive-merge")

# Channel palette for the omero block / thumbnail (cycled if >len channels).
DEFAULT_HEX_COLORS = ["001AFF", "00FF00", "FF0000", "FFFF00", "00FFFF",
                      "FF00FF", "FFFFFF", "FF8000", "8000FF", "00FF80"]


def _hex_to_rgb01(h):
    h = h.lstrip("#")
    return (int(h[0:2], 16) / 255.0, int(h[2:4], 16) / 255.0, int(h[4:6], 16) / 255.0)


# --------------------------------------------------------------------------- #
# 1. PARSE THE .afi
# --------------------------------------------------------------------------- #
def parse_afi(afi_path, file_paths=None):
    """
    Parse an Aperio .afi <ImageList>. Returns an ordered list of dicts:
    {'channel_name': str, 'path': absolute_path}.
    """
    afi_dir = os.path.dirname(os.path.abspath(afi_path))
    root = ET.parse(afi_path).getroot()

    def local(tag):                      # strip any XML namespace
        return tag.split("}")[-1]

    override = {}
    if file_paths:
        for fp in file_paths:
            override[os.path.basename(fp)] = os.path.abspath(fp)

    channels = []
    for img in root:
        if local(img.tag) != "Image":
            continue
        name = rel = None
        for child in img:
            t = local(child.tag)
            if t == "ChannelName":
                name = (child.text or "").strip()
            elif t == "Path":
                rel = (child.text or "").strip()
        if not rel:
            continue
        base = os.path.basename(rel)
        if base in override:
            resolved = override[base]
        elif os.path.isabs(rel):
            resolved = rel
        else:
            resolved = os.path.abspath(os.path.join(afi_dir, rel))
        channels.append({"channel_name": name or base, "path": resolved})
    return channels


# --------------------------------------------------------------------------- #
# 2. PIXEL HELPERS
# --------------------------------------------------------------------------- #
def _read_plane(path):
    """Full-resolution 2D plane from a single-channel OME-TIFF.

    is_ome=False on purpose: read THIS file's own pixels rather than triggering
    tifffile's multi-file OME assembly across the whole .afi set.
    """
    with tifffile.TiffFile(path, is_ome=False) as tif:
        arr = tif.series[0].asarray()
    arr = np.squeeze(arr)
    if arr.ndim != 2:                    # unexpected extra dims -> take first plane
        arr = arr.reshape((-1,) + arr.shape[-2:])[0]
    return arr


def _fit_plane(plane, H, W):
    """Pad (zeros) or crop a plane to exactly H x W."""
    if plane.shape == (H, W):
        return plane
    out = np.zeros((H, W), dtype=plane.dtype)
    hh, ww = min(plane.shape[0], H), min(plane.shape[1], W)
    out[:hh, :ww] = plane[:hh, :ww]
    return out


def _downsample_plane(plane, nh, nw):
    """Downsample a 2D plane to nh x nw (area interpolation when cv2 is present)."""
    if _HAVE_CV2:
        try:
            return cv2.resize(plane, (nw, nh), interpolation=cv2.INTER_AREA)
        except Exception:
            pass
    sh = max(1, plane.shape[0] // nh)
    sw = max(1, plane.shape[1] // nw)
    return _fit_plane(plane[::sh, ::sw], nh, nw)


# --------------------------------------------------------------------------- #
# 3. MERGE -> SINGLE OME-TIFF (pyramidal by default)
# --------------------------------------------------------------------------- #
def merge_to_ome_tiff(channels, output_path, tile=1024, pyramid=True,
                      pyramid_levels=None, downsample=2,
                      compression="adobe_deflate"):
    """Merge single-channel files (in .afi order) into one OME-TIFF (C, Y, X)."""
    if not channels:
        raise ValueError("no channels to merge")

    names = [c["channel_name"] for c in channels]
    paths = [c["path"] for c in channels]
    for p in paths:
        if not os.path.exists(p):
            raise FileNotFoundError(p)

    p0 = _read_plane(paths[0])
    H, W = p0.shape
    dtype = p0.dtype
    C = len(paths)
    logger.info(f"Merging {C} channels @ {H}x{W} ({dtype}) -> {output_path}")

    workdir = os.path.dirname(os.path.abspath(output_path)) or "."

    # ---- simple path: uncompressed memmap IS the merged OME-TIFF ---------- #
    if not pyramid:
        if os.path.exists(output_path):
            os.remove(output_path)
        merged = tifffile.memmap(
            output_path, shape=(C, H, W), dtype=dtype, bigtiff=True, ome=True,
            photometric="minisblack",
            metadata={"axes": "CYX", "Channel": {"Name": names}},
        )
        try:
            merged[0] = p0
            merged.flush()
            del p0
            for i in range(1, C):
                logger.info(f"  channel {i} ({names[i]})")
                merged[i] = _fit_plane(_read_plane(paths[i]), H, W)
                merged.flush()
        finally:
            del merged
        return names

    # ---- pyramidal path: stage a flat memmap, then write sub-resolutions -- #
    flat_path = os.path.join(workdir, ".__merge_flat.dat")
    if os.path.exists(flat_path):
        os.remove(flat_path)
    flat = np.memmap(flat_path, mode="w+", dtype=dtype, shape=(C, H, W))
    try:
        flat[0] = p0
        del p0
        for i in range(1, C):
            logger.info(f"  channel {i} ({names[i]})")
            flat[i] = _fit_plane(_read_plane(paths[i]), H, W)
        flat.flush()

        if pyramid_levels is None:
            pyramid_levels = 0
            h, w = H, W
            while min(h, w) > tile:
                h //= downsample
                w //= downsample
                pyramid_levels += 1
        logger.info(f"Writing pyramidal OME-TIFF, {pyramid_levels} sub-resolutions")

        opts = dict(tile=(tile, tile), photometric="minisblack",
                    compression=compression)
        tmp_levels = []
        with tifffile.TiffWriter(output_path, bigtiff=True, ome=True) as tw:
            tw.write(flat, subifds=pyramid_levels,
                     metadata={"axes": "CYX", "Channel": {"Name": names}}, **opts)

            prev = flat
            for lvl in range(1, pyramid_levels + 1):
                nh = max(1, prev.shape[1] // downsample)
                nw = max(1, prev.shape[2] // downsample)
                lp = os.path.join(workdir, f".__merge_lvl{lvl}.dat")
                cur = np.memmap(lp, mode="w+", dtype=dtype, shape=(C, nh, nw))
                for c in range(C):
                    cur[c] = _downsample_plane(np.asarray(prev[c]), nh, nw)
                cur.flush()
                tw.write(cur, subfiletype=1, **opts)
                prev = cur
                tmp_levels.append(lp)
        for lp in tmp_levels:
            if os.path.exists(lp):
                os.remove(lp)
    finally:
        del flat
        if os.path.exists(flat_path):
            os.remove(flat_path)
    return names


# --------------------------------------------------------------------------- #
# 4. CONVERT -> OME-ZARR (bioformats2raw)
# --------------------------------------------------------------------------- #
def convert_to_ome_zarr(merged_path, target_dir, uuid, max_workers=8,
                        bf2raw="bioformats2raw"):
    zarr_out = f"{uuid}-spatial-viz.zarr"
    zarr_out_path = os.path.join(target_dir, zarr_out)
    if os.path.exists(zarr_out_path):
        shutil.rmtree(zarr_out_path)

    logger.info(f"[{uuid}] running bioformats2raw ...")
    bash_script = f"""
    cd "{target_dir}"
    # point JNA at the conda env's lib (sibling of bioformats2raw's bin) so the
    # native blosc library is found on any platform
    export JAVA_OPTS="$JAVA_OPTS -Djna.library.path=$(dirname "$(dirname "$(command -v {bf2raw})")")/lib"
    {bf2raw} "{os.path.abspath(merged_path)}" {zarr_out} --max-workers {max_workers} -p
    """
    subprocess.run(bash_script, shell=True, check=True, executable="/bin/bash")

    if not os.path.exists(zarr_out_path):
        raise RuntimeError(f"bioformats2raw finished but {zarr_out_path} not created")
    return zarr_out_path


# --------------------------------------------------------------------------- #
# 5. INJECT .zattrs (omero) + COMPOSITE THUMBNAIL
# --------------------------------------------------------------------------- #
def finalize_zarr(zarr_out_path, channel_names, keep_ome_dir=True):
    """Returns a list of channel dicts (label, color, active, window) for the manifest."""
    import zarr

    zattrs_path = os.path.join(zarr_out_path, "0", ".zattrs")
    if not os.path.exists(zattrs_path):
        matches = [m for m in glob.glob(os.path.join(zarr_out_path, "**", ".zattrs"),
                                        recursive=True)
                   if '"multiscales"' in open(m).read()]
        if not matches:
            logger.error(f"no multiscales .zattrs under {zarr_out_path}")
            return []
        zattrs_path = matches[0]

    with open(zattrs_path) as f:
        zattrs = json.load(f)

    datasets = zattrs["multiscales"][0]["datasets"]
    paths = [d["path"] for d in datasets]
    contrast_level = paths[len(paths) // 2]   # mid level -> fast, representative
    thumb_level = paths[-1]                    # smallest level -> thumbnail

    group_dir = os.path.dirname(zattrs_path)
    root = zarr.group(store=zarr.DirectoryStore(group_dir))
    contrast_data = root[contrast_level]
    thumb_data = root[thumb_level]

    # OME-Zarr axis order is (t, c, z, y, x)
    *_, th, tw = thumb_data.shape
    thumb_rgb = np.zeros((th, tw, 3), dtype=np.float32)
    n_ch = contrast_data.shape[1]

    omero_channels = []
    for i in range(n_ch):
        name = channel_names[i] if i < len(channel_names) else f"Channel {i}"
        hex_color = DEFAULT_HEX_COLORS[i % len(DEFAULT_HEX_COLORS)]

        cslice = np.asarray(contrast_data[0, i, 0, :, :]).astype(np.float32)
        c_min, c_max = float(np.min(cslice)), float(np.max(cslice))
        c_start = float(np.percentile(cslice, 1))
        c_end = float(np.percentile(cslice, 99))
        if c_start == c_end:               # uniform/blank channel failsafe
            c_end = c_start + 1.0

        window = {"min": int(c_min * 0.66), "max": max(1, int(c_max * 0.66)),
                  "start": c_start, "end": c_end}
        omero_channels.append({
            "active": True, "coefficient": 1.0, "color": hex_color,
            "family": "linear", "inverted": False, "label": name,
            "window": window,
        })

        # composite thumbnail, normalised by this channel's own contrast window
        t_slice = np.asarray(thumb_data[0, i, 0, :, :]).astype(np.float32)
        norm = np.clip((t_slice - c_start) / (c_end - c_start), 0, 1)
        r, g, b = _hex_to_rgb01(hex_color)
        thumb_rgb[..., 0] += norm * r
        thumb_rgb[..., 1] += norm * g
        thumb_rgb[..., 2] += norm * b

    zattrs["omero"] = {"version": "0.4", "name": "Tissue Image",
                       "channels": omero_channels}
    with open(zattrs_path, "w") as f:
        json.dump(zattrs, f, indent=2)
    logger.info(f"injected omero metadata for {n_ch} channels")

    if _HAVE_PIL:
        out = np.clip(thumb_rgb * 255, 0, 255).astype(np.uint8)
        img = Image.fromarray(out)
        max_dim = 512
        if max(img.width, img.height) > max_dim:
            scale = max_dim / max(img.width, img.height)
            img = img.resize(
                (max(1, int(img.width * scale)), max(1, int(img.height * scale))),
                Image.LANCZOS,
            )
        img.save(os.path.join(zarr_out_path, "thumbnail.png"))
        logger.info("wrote thumbnail.png")

    if not keep_ome_dir:
        ome_dir = os.path.join(zarr_out_path, "OME")
        if os.path.isdir(ome_dir):
            shutil.rmtree(ome_dir)

    return [{"label": ch["label"], "color": ch["color"], "active": ch["active"],
             "window": ch["window"]} for ch in omero_channels]


# --------------------------------------------------------------------------- #
# 6. MANIFEST HELPER
# --------------------------------------------------------------------------- #
def _update_manifest(output_dir, uuid, channels):
    """Write or update tissue-set-manifest.json with contrast data for this uuid."""
    manifest_path = os.path.join(output_dir, "tissue-set-manifest.json")
    if os.path.exists(manifest_path):
        with open(manifest_path) as f:
            manifest = json.load(f)
    else:
        manifest = {}

    entry = manifest.setdefault(uuid, {})
    entry["channels"] = channels

    with open(manifest_path, "w") as f:
        json.dump(manifest, f, indent=4)
    write_assistant_metadata(
        os.path.join(output_dir, f"{uuid}-spatial-viz.zarr"),
        uuid,
        entry,
        expression_transform="not_applicable",
    )
    logger.info(f"[{uuid}] wrote channel contrast to {manifest_path}")


# --------------------------------------------------------------------------- #
# 7. DRIVER
# --------------------------------------------------------------------------- #
def run(afi_path, output_dir, uuid=None, file_paths=None, tile=1024,
        pyramid=True, pyramid_levels=None, make_zarr=True, max_workers=8,
        keep_merged=False, bf2raw="bioformats2raw", keep_ome_dir=True):
    os.makedirs(output_dir, exist_ok=True)
    if uuid is None:
        uuid = os.path.splitext(os.path.basename(afi_path))[0]

    channels = parse_afi(afi_path, file_paths=file_paths)
    logger.info(f"[{uuid}] {len(channels)} channels from afi: "
                f"{[c['channel_name'] for c in channels]}")

    merged_path = os.path.join(output_dir, f"{uuid}-merged.ome.tif")
    if os.path.exists(merged_path):
        os.remove(merged_path)

    names = merge_to_ome_tiff(channels, merged_path, tile=tile, pyramid=pyramid,
                              pyramid_levels=pyramid_levels)
    logger.info(f"[{uuid}] merged OME-TIFF: {merged_path}")

    if not make_zarr:
        return merged_path

    zarr_path = convert_to_ome_zarr(merged_path, output_dir, uuid,
                                    max_workers=max_workers, bf2raw=bf2raw)
    channels = finalize_zarr(zarr_path, names, keep_ome_dir=keep_ome_dir)
    logger.info(f"[{uuid}] OME-Zarr ready: {zarr_path}")
    _update_manifest(output_dir, uuid, channels)

    if not keep_merged:
        try:
            os.remove(merged_path)
        except OSError:
            pass
    return zarr_path


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--afi", required=True, help="Path to the .afi ImageList")
    ap.add_argument("--output-dir", required=True, help="Where outputs are written")
    ap.add_argument("--uuid", default=None, help="Output name stem (default: afi basename)")
    ap.add_argument("--files", nargs="*", default=None,
                    help="Optional explicit channel files; matched to afi by basename")
    ap.add_argument("--tile", type=int, default=1024, help="Tile size (default 1024)")
    ap.add_argument("--no-pyramid", action="store_true",
                    help="Write a flat (uncompressed memmap) OME-TIFF instead of pyramidal")
    ap.add_argument("--pyramid-levels", type=int, default=None,
                    help="Force number of sub-resolutions (default: auto until <= tile)")
    ap.add_argument("--no-zarr", action="store_true", help="Stop after the merged OME-TIFF")
    ap.add_argument("--max-workers", type=int, default=8, help="bioformats2raw workers")
    ap.add_argument("--keep-merged", action="store_true",
                    help="Keep the intermediate OME-TIFF after zarr conversion")
    ap.add_argument("--bf2raw", default="bioformats2raw", help="bioformats2raw executable")
    args = ap.parse_args()

    run(args.afi, args.output_dir, uuid=args.uuid, file_paths=args.files,
        tile=args.tile, pyramid=not args.no_pyramid, pyramid_levels=args.pyramid_levels,
        make_zarr=not args.no_zarr, max_workers=args.max_workers,
        keep_merged=args.keep_merged, bf2raw=args.bf2raw)


if __name__ == "__main__":
    main()
