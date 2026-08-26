#!/usr/bin/env python
"""Merge Xenium morphology channels with N post-Xenium imaging rounds into one
pyramidal OME-TIFF on the morphology pixel grid.

Generalization of xenium_combine_align.py (single hardcoded aligned image) to
the LN_Aging layout: each tissue has 0-4 post-Xenium rounds (T1..T4), each a
2-channel (BFMono, DAPI) OME-TIFF at 0.1625 um/px with a Xenium Explorer
alignment matrix mapping ALIGNED-image pixels -> MORPHOLOGY-image pixels
(both full resolution): [x_m, y_m, 1]^T = M @ [x_a, y_a, 1]^T.

A round may carry several matrices (tissue aligned in pieces, e.g.
TIS10745-001-001 T1 upper/lower): the same image is warped once per matrix and
composited with a per-pixel maximum.

Usage
-----
  python merge_post_xenium.py \
      --xenium-dir staging/TIS10736-002-001 \
      --round T1=/path/T1.ome.tif=/path/T1_matrix.csv \
      --round T2=/path/T2.ome.tif=/path/T2a.csv,/path/T2b.csv \
      --out merged/TIS10736-002-001.ome.tif [--level 4]
"""

import argparse
import os
import re
import time
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import tifffile
import zarr
from scipy import ndimage

MORPH_PX_UM = 0.2125
TILE = 1024
BLOCK = 4096  # output block edge, in pixels


# --------------------------------------------------------------------------- IO

def morph_sources(morph_dir):
    """Morphology layout differs by Xenium Onboard Analysis version:
      pre-v4: one file per channel, morphology_focus_0000..000N.ome.tif
              (multi-file OME; open with is_ome=False)  -> ('multi', [paths])
      v4+:    a single multi-channel pyramidal morphology_focus.ome.tif
                                                         -> ('single', [path])
    """
    # one-file-per-channel names seen in the wild:
    #   morphology_focus_0000.ome.tif   (XOA v1-3)
    #   ch0000_dapi.ome.tif             (XOA v4, LN_Aging 2025+ runs)
    multi = sorted(
        os.path.join(morph_dir, f)
        for f in os.listdir(morph_dir)
        if re.fullmatch(r"(morphology_focus_\d+|ch\d{4}_.+)\.ome\.tif", f)
    )
    if multi:
        return "multi", multi
    single = sorted(
        os.path.join(morph_dir, f)
        for f in os.listdir(morph_dir)
        if f.endswith(".ome.tif")
    )
    if len(single) == 1:
        return "single", single
    raise SystemExit(f"no recognizable morphology image in {morph_dir}/ "
                     f"(found: {[os.path.basename(p) for p in single]})")


def morph_pixel_um(path):
    with tifffile.TiffFile(path, is_ome=False) as t:
        xml = t.pages[0].description or ""
    m = re.search(r'PhysicalSizeX="([\d.eE+-]+)"', xml)
    return float(m.group(1)) if m else MORPH_PX_UM


def channel_names_from_xml(path):
    """Names of the <Channel> elements in the file's OME-XML, in order."""
    with tifffile.TiffFile(path) as t:
        xml = t.ome_metadata or ""
    return re.findall(r"<Channel [^>]*?Name=\"([^\"]*)\"", xml)


def morph_channel_names(mfiles):
    """One name per morphology file. Xenium's first channel file declares all
    channels in its OME-XML (multi-file OME); if it doesn't, fall back to each
    file's own first channel name, then to a generic name.
    """
    names = channel_names_from_xml(mfiles[0])
    with tifffile.TiffFile(mfiles[0]) as t:
        xml = t.ome_metadata or ""
    purposes = re.findall(r'<M K="Purpose">([^<]*)</M>', xml)
    if purposes and len(purposes) == len(names):
        names = [f"{n} ({p})" for n, p in zip(names, purposes)]
    if len(names) != len(mfiles):
        names = []
        for i, f in enumerate(mfiles):
            own = channel_names_from_xml(f)
            names.append(own[0] if own else f"morph_{i}")
    return names


def level_store(path, level, is_ome=True):
    """Zarr array for one pyramid level. Caller keeps the TiffFile alive."""
    # Morphology files must be opened with is_ome=False: tifffile cannot build
    # an OME series for a multi-file pyramid, which hides the sub-IFD levels.
    tf = tifffile.TiffFile(path, is_ome=is_ome)
    return tf, zarr.open(tf.series[0].aszarr(level=level), mode="r")


def level_shapes(path, is_ome=True):
    with tifffile.TiffFile(path, is_ome=is_ome) as t:
        return [lvl.shape for lvl in t.series[0].levels]


# -------------------------------------------------------------------- transform

def scaled_inverse(M, level):
    """(matrix, offset) in (row, col) order mapping MORPHOLOGY -> ALIGNED coords
    at the given pyramid level, for scipy.ndimage.affine_transform (which pulls:
    input_coord = matrix @ output_coord + offset). matrix.csv is (x, y) and maps
    aligned -> morph, so invert and swap axes. Both pyramids halve per level, so
    only the translation rescales.
    """
    A = M[:2, :2]
    t = M[:2, 2] / (2 ** level)
    Ai = np.linalg.inv(A)
    ti = -Ai @ t
    mat = np.array([[Ai[1, 1], Ai[1, 0]], [Ai[0, 1], Ai[0, 0]]])  # xy -> yx
    off = np.array([ti[1], ti[0]])
    return mat, off


def warp_into(dst, src_zarr, src_ch, mat, off, order=1, workers=8,
              combine="replace", log=print):
    """Fill dst (2-D, morphology grid) by pulling from src_zarr[src_ch]
    block-wise. combine='max' merges with what is already in dst (multi-matrix
    compositing); 'replace' overwrites.
    """
    H, W = dst.shape
    sH, sW = src_zarr.shape[-2:]
    blocks = [
        (y, min(y + BLOCK, H), x, min(x + BLOCK, W))
        for y in range(0, H, BLOCK)
        for x in range(0, W, BLOCK)
    ]
    done = [0]

    def do_block(b):
        y0, y1, x0, x1 = b
        corners = np.array([[y0, x0], [y0, x1], [y1, x0], [y1, x1]], float)
        src_pts = corners @ mat.T + off
        lo = np.floor(src_pts.min(0)).astype(int) - 2
        hi = np.ceil(src_pts.max(0)).astype(int) + 2
        iy0, ix0 = np.clip(lo, 0, [sH, sW])
        iy1, ix1 = np.clip(hi, 0, [sH, sW])
        if iy1 <= iy0 or ix1 <= ix0:
            if combine == "replace":
                dst[y0:y1, x0:x1] = 0  # block outside the aligned image
        else:
            sub = src_zarr[src_ch, iy0:iy1, ix0:ix1]
            local_off = mat @ np.array([y0, x0]) + off - np.array([iy0, ix0])
            block = ndimage.affine_transform(
                sub, mat, offset=local_off, output_shape=(y1 - y0, x1 - x0),
                order=order, mode="constant", cval=0, prefilter=False,
            )
            if combine == "max":
                dst[y0:y1, x0:x1] = np.maximum(dst[y0:y1, x0:x1], block)
            else:
                dst[y0:y1, x0:x1] = block
        done[0] += 1
        if done[0] % 20 == 0 or done[0] == len(blocks):
            log(f"      block {done[0]}/{len(blocks)}")

    # tifffile decode and ndimage both release the GIL, so threads scale here
    with ThreadPoolExecutor(workers) as ex:
        list(ex.map(do_block, blocks))


def copy_into(dst, src_zarr, workers=8, src_ch=None):
    """Straight block copy for channels already on the morphology grid.
    src_ch selects a channel of a 3-D (C, H, W) source; None = 2-D source."""
    H, W = dst.shape
    blocks = [
        (y, min(y + BLOCK, H), x, min(x + BLOCK, W))
        for y in range(0, H, BLOCK)
        for x in range(0, W, BLOCK)
    ]

    def do_block(b):
        y0, y1, x0, x1 = b
        if src_ch is None:
            dst[y0:y1, x0:x1] = src_zarr[y0:y1, x0:x1]
        else:
            dst[y0:y1, x0:x1] = src_zarr[src_ch, y0:y1, x0:x1]

    with ThreadPoolExecutor(workers) as ex:
        list(ex.map(do_block, blocks))


# ----------------------------------------------------------------------- output

def downsample2(a):
    """2x2 mean over the last two axes, cropping odd edges."""
    C, H, W = a.shape
    H2, W2 = H // 2 * 2, W // 2 * 2
    v = a[:, :H2, :W2].astype(np.float32)
    v = v.reshape(C, H2 // 2, 2, W2 // 2, 2).mean(axis=(2, 4))
    return v.astype(a.dtype)


def write_pyramid(out, base, names, px_um, compression="zlib", log=print):
    C, H, W = base.shape
    nlevels = max(1, int(np.floor(np.log2(max(H, W) / TILE))) + 1)
    log(f"  writing {out}  {C}x{H}x{W} {base.dtype}, {nlevels} levels")
    opts = dict(tile=(TILE, TILE), compression=compression, photometric="minisblack")
    with tifffile.TiffWriter(out, bigtiff=True, ome=True) as tw:
        tw.write(
            base, subifds=nlevels - 1,
            metadata={
                "axes": "CYX",
                "Channel": {"Name": names},
                "PhysicalSizeX": px_um, "PhysicalSizeXUnit": "µm",
                "PhysicalSizeY": px_um, "PhysicalSizeYUnit": "µm",
            },
            **opts,
        )
        cur = base
        for lvl in range(1, nlevels):
            cur = downsample2(np.asarray(cur))
            log(f"    level {lvl} {cur.shape}")
            tw.write(cur, subfiletype=1, **opts)


# ------------------------------------------------------------------------- main

def parse_round(spec):
    """'NAME=TIF=MATRIX[,MATRIX2]' -> (name, tif, [matrices])"""
    parts = spec.split("=")
    if len(parts) != 3:
        raise argparse.ArgumentTypeError(
            f"--round must be NAME=TIF=MATRIX[,MATRIX2]: {spec!r}")
    name, tif, mtx = parts
    matrices = mtx.split(",")
    for p in [tif] + matrices:
        if not os.path.exists(p):
            raise argparse.ArgumentTypeError(f"not found: {p}")
    return name, tif, matrices


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--xenium-dir", required=True,
                    help="extracted xenium run dir (contains morphology_focus/)")
    ap.add_argument("--round", dest="rounds", action="append", required=True,
                    type=parse_round, metavar="NAME=TIF=MATRIX[,MATRIX2]")
    ap.add_argument("--out", required=True, help="output .ome.tif")
    ap.add_argument("--level", type=int, default=0,
                    help="pyramid level to work at; 0 = full res (default)")
    ap.add_argument("--order", type=int, default=1,
                    help="warp interpolation: 1=bilinear (default), 3=cubic")
    ap.add_argument("--workers", type=int, default=min(16, os.cpu_count() or 8))
    ap.add_argument("--compression", default="zlib", help="'zlib', 'lzw', or 'none'")
    ap.add_argument("--tmpdir", default=None,
                    help="scratch memmap dir (default: dir of --out)")
    a = ap.parse_args()

    t_start = time.time()

    def log(m):
        print(f"[{time.time() - t_start:6.1f}s] {m}", flush=True)

    morph_dir = os.path.join(a.xenium_dir, "morphology_focus")
    morph_mode, mfiles = morph_sources(morph_dir)
    px_um = morph_pixel_um(mfiles[0])
    shape0 = level_shapes(mfiles[0], is_ome=False)[a.level]
    H, W = shape0[-2:]
    log(f"morphology grid ({morph_mode}) at level {a.level}: {W} x {H} px "
        f"({px_um * 2 ** a.level:.4f} um/px)")

    if morph_mode == "multi":
        morph_names = list(morph_channel_names(mfiles))
    else:
        with tifffile.TiffFile(mfiles[0], is_ome=False) as t:
            n_morph = t.series[0].shape[0] if len(t.series[0].shape) == 3 else 1
        morph_names = channel_names_from_xml(mfiles[0])
        morph_names = (morph_names + [f"morph_{i}" for i in
                                      range(len(morph_names), n_morph)])[:n_morph]
    names = list(morph_names)
    round_channels = {}  # round name -> channel names in that tif
    for rname, tif, matrices in a.rounds:
        ch = channel_names_from_xml(tif)
        with tifffile.TiffFile(tif) as t:
            nch = t.series[0].shape[0] if len(t.series[0].shape) == 3 else 1
        ch = (ch + [f"ch{i}" for i in range(len(ch), nch)])[:nch]
        round_channels[rname] = ch
        names += [f"{rname}_{c}" for c in ch]
        log(f"round {rname}: {nch} channels {ch}, {len(matrices)} matrix(es)")

    C = len(names)
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    tmpdir = a.tmpdir or os.path.dirname(os.path.abspath(a.out))
    tmp = os.path.join(tmpdir, f".merge_{os.getpid()}.dat")
    log(f"channels ({C}): {names}")
    log(f"scratch: {tmp} ({C * H * W * 2 / 2**30:.1f} GiB)")
    base = np.memmap(tmp, dtype=np.uint16, mode="w+", shape=(C, H, W))
    try:
        ci = 0
        if morph_mode == "multi":
            for f in mfiles:
                log(f"  copying {os.path.basename(f)} -> channel {ci} ({names[ci]})")
                tf, z = level_store(f, a.level, is_ome=False)
                try:
                    copy_into(base[ci], z, workers=a.workers)
                finally:
                    tf.close()
                ci += 1
        else:
            tf, z = level_store(mfiles[0], a.level, is_ome=False)
            try:
                for c in range(len(morph_names)):
                    log(f"  copying {os.path.basename(mfiles[0])}[{c}] "
                        f"-> channel {ci} ({names[ci]})")
                    copy_into(base[ci], z, workers=a.workers,
                              src_ch=c if z.ndim == 3 else None)
                    ci += 1
            finally:
                tf.close()

        class _As3D:
            """Presents a 2-D zarr array as (1, H, W) for warp_into."""
            def __init__(self, z2d):
                self.z2d = z2d
                self.shape = (1,) + z2d.shape
            def __getitem__(self, key):
                _, ys, xs = key
                return self.z2d[ys, xs]

        for rname, tif, matrices in a.rounds:
            tf, z = level_store(tif, a.level)
            try:
                zz = z if z.ndim == 3 else _As3D(z)
                log(f"  round {rname} source level {a.level}: {zz.shape}")
                for k in range(zz.shape[0]):
                    for mi, mpath in enumerate(matrices):
                        M = np.loadtxt(mpath, delimiter=",")
                        mat, off = scaled_inverse(M, a.level)
                        combine = "replace" if mi == 0 else "max"
                        log(f"  warping {rname} ch{k} (matrix {mi + 1}/"
                            f"{len(matrices)}, {combine}) -> channel {ci} ({names[ci]})")
                        warp_into(base[ci], zz, k, mat, off, order=a.order,
                                  workers=a.workers, combine=combine, log=log)
                    ci += 1
            finally:
                tf.close()

        base.flush()
        write_pyramid(a.out, base, names, px_um * 2 ** a.level,
                      compression=None if a.compression == "none" else a.compression,
                      log=log)
    finally:
        del base
        if os.path.exists(tmp):
            os.remove(tmp)
    log(f"done -> {a.out} ({os.path.getsize(a.out) / 2**30:.2f} GiB)")


if __name__ == "__main__":
    main()
