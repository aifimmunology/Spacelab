#!/usr/bin/env python
"""Merge Xenium morphology channels with N post-Xenium imaging rounds into one
pyramidal image on the morphology pixel grid.

Each round is an OME-TIFF plus a Xenium Explorer alignment matrix mapping
ALIGNED-image pixels -> MORPHOLOGY-image pixels (both full resolution):
[x_m, y_m, 1]^T = M @ [x_a, y_a, 1]^T. A round given with no matrix
(--round NAME=TIF) is taken to be already on the morphology pixel grid and
resampled with the identity. Rounds may be planar multi-channel
(e.g. 2-channel BFMono/DAPI) or interleaved RGB (e.g. post-Xenium H&E); both
are handled, one output channel per plane.

A round may carry several matrices (tissue aligned in pieces, e.g.
TIS10745-001-001 T1 upper/lower): the same image is warped once per matrix and
composited with a per-pixel maximum.

Output format follows --out:
  *.zarr      OME-Zarr in the bioformats2raw layout the app reads directly.
              Every pyramid level is built from the matching level of each
              source pyramid, so nothing is ever held at full size and no
              intermediate TIFF or bioformats2raw pass is needed. Preferred.
  *.ome.tif   pyramidal OME-TIFF, via a (C, H, W) memmap on --tmpdir, for
              handing the merged image to other tools.

Usage
-----
  # single tissue, H&E round, straight to an app-ready zarr
  python merge_post_xenium.py \
      --xenium-dir staging/TIS10736-002-001 \
      --round HE=/path/he.ome.tif=/path/he_matrix.csv --invert HE \
      --out data_app_ready/<uuid>-spatial-viz.zarr

  # several rounds, one of them aligned in two pieces, as an OME-TIFF
  python merge_post_xenium.py \
      --xenium-dir staging/TIS10736-002-001 \
      --round T1=/path/T1.ome.tif=/path/T1_matrix.csv \
      --round T2=/path/T2.ome.tif=/path/T2a.csv,/path/T2b.csv \
      --out merged/TIS10736-002-001.ome.tif [--level 4]
"""

import argparse
import json
import os
import re
import shutil
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import numcodecs
import numpy as np
import tifffile
import zarr
from scipy import ndimage

MORPH_PX_UM = 0.2125   # last-resort fallback; see morph_pixel_um()
MATRIX_SCALE_TOL = 0.05
TILE = 1024
BLOCK = 4096   # output block edge, in pixels
DBLOCK = 2048  # output block edge for pyramid downsampling
ZARR_CHUNK = 1024
# the app switches on this many channels by default (DEFAULT_ACTIVE_CHANNELS in
# src/config/constants.ts) and paints them in this order
FIRST_COLORS = ["0000FF", "00FF00", "FF00FF", "FFFF00"]
RGB_COLORS = ["FF0000", "00FF00", "0000FF"]
N_ACTIVE = 4


# --------------------------------------------------------------------------- IO

def morph_sources(xenium_dir):
    """Locate the morphology image(s) in a Xenium run. Two layouts exist, and
    the run directory is the only reliable starting point for either:

      <run>/morphology_focus/     a directory, holding one file per channel
                                  (morphology_focus_0000.ome.tif, XOA v1-3, or
                                  ch0000_dapi.ome.tif, XOA v4) -> ('multi', [paths])
                                  or a single combined multi-channel pyramidal
                                  file                         -> ('single', [path])
      <run>/morphology_focus.ome.tif   the combined file sitting at the run root
                                  with no directory at all     -> ('single', [path])

    Returns (mode, paths); open these with is_ome=False, since a multi-file OME
    otherwise pulls in its siblings.
    """
    morph_dir = os.path.join(xenium_dir, "morphology_focus")
    if os.path.isdir(morph_dir):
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

    flat = os.path.join(xenium_dir, "morphology_focus.ome.tif")
    if os.path.isfile(flat):
        return "single", [flat]

    raise SystemExit(
        f"no morphology image in {xenium_dir}: expected either a "
        f"morphology_focus/ directory or a morphology_focus.ome.tif file")


def tif_pixel_um(path):
    """PhysicalSizeX (um/px) from a TIFF's OME-XML header, or None if absent."""
    with tifffile.TiffFile(path, is_ome=False) as t:
        xml = t.pages[0].description or ""
    m = re.search(r'PhysicalSizeX="([\d.eE+-]+)"', xml)
    return float(m.group(1)) if m else None


def morph_pixel_um(path, xenium_dir=None, log=print):
    """Morphology pixel size, preferring what the data says over the constant:
    the image's own PhysicalSizeX, then `pixel_size` from experiment.xenium,
    then MORPH_PX_UM with a warning. 0.2125 is right for every run seen so far
    but it is a field in experiment.xenium, not an instrument invariant."""
    px = tif_pixel_um(path)
    if px:
        return px
    spec = os.path.join(xenium_dir or "", "experiment.xenium")
    if xenium_dir and os.path.exists(spec):
        try:
            with open(spec) as f:
                px = float(json.load(f)["pixel_size"])
            if px > 0:
                return px
        except (OSError, ValueError, TypeError, KeyError) as e:
            log(f"WARNING: could not read pixel_size from {spec}: {e}")
    log(f"WARNING: no PhysicalSizeX in {os.path.basename(path)} and no usable "
        f"pixel_size in experiment.xenium; falling back to {MORPH_PX_UM} um/px")
    return MORPH_PX_UM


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


class PlaneSource:
    """Axes-aware access to the 2-D planes of one pyramid level.

    Three shapes turn up and the rank alone does not tell them apart:
      (Y, X)     one plane -- a single-channel morphology file
      (C, Y, X)  planar multi-channel -- post-Xenium BFMono/DAPI rounds
      (Y, X, S)  interleaved samples -- RGB brightfield, e.g. post-Xenium H&E
    Treating (Y, X, S) as channel-first reports tens of thousands of channels
    (a 60680 x 24096 H&E becomes "60680 channels"), so the series' axes string
    decides, never the rank.
    """

    def __init__(self, z, axes):
        self.z = z
        self.axes = axes
        if len(z.shape) < 3:
            self.mode, self.nplanes = "single", 1
        elif axes.endswith("S"):
            self.mode, self.nplanes = "sample", z.shape[-1]
        else:
            self.mode, self.nplanes = "plane", z.shape[0]
        self.hw = z.shape[-3:-1] if self.mode == "sample" else z.shape[-2:]

    @property
    def dtype(self):
        return self.z.dtype

    def read(self, plane, y0, y1, x0, x1):
        if self.mode == "single":
            return np.asarray(self.z[y0:y1, x0:x1])
        if self.mode == "sample":
            return np.asarray(self.z[y0:y1, x0:x1, plane])
        return np.asarray(self.z[plane, y0:y1, x0:x1])


def open_level(path, level, is_ome=True):
    """(TiffFile, PlaneSource) for one pyramid level. Caller closes the TiffFile.

    Morphology files must be opened with is_ome=False: tifffile cannot build an
    OME series for a multi-file pyramid, which hides the sub-IFD levels.
    """
    tf = tifffile.TiffFile(path, is_ome=is_ome)
    series = tf.series[0]
    level = min(level, len(series.levels) - 1)
    return tf, PlaneSource(zarr.open(series.aszarr(level=level), mode="r"),
                           series.axes)


def level_shapes(path, is_ome=True):
    with tifffile.TiffFile(path, is_ome=is_ome) as t:
        return [lvl.shape for lvl in t.series[0].levels]


def plane_count(path, is_ome=True):
    tf, src = open_level(path, 0, is_ome=is_ome)
    try:
        return src.nplanes, src.mode
    finally:
        tf.close()


def plane_names(path, nplanes, mode):
    """One name per plane of a round image.

    An interleaved RGB file declares a single <Channel> covering all three
    samples, so its OME name describes the image, not the planes -- name those
    R/G/B instead.
    """
    if mode == "sample":
        return list("RGB")[:nplanes] if nplanes == 3 else \
            [f"s{i}" for i in range(nplanes)]
    names = channel_names_from_xml(path)
    return (names + [f"ch{i}" for i in range(len(names), nplanes)])[:nplanes]


def value_range(path, is_ome=True):
    """Top of a round's value range: what to subtract from when inverting, and
    the display maximum for an RGB round.

    Read off the coarsest pyramid level, which is small and cheap: a fixed
    dtype maximum would be wrong for a uint16 brightfield that only fills the
    bottom few thousand counts.
    """
    with tifffile.TiffFile(path, is_ome=is_ome) as t:
        return int(np.asarray(t.series[0].levels[-1].asarray()).max())


# -------------------------------------------------------------------- transform

def load_matrix(path):
    """A Xenium Explorer alignment matrix, or the identity when path is None
    (a round that is already on the morphology pixel grid). The identity still
    goes through the warp path so pyramid-depth and size differences between
    the round and the morphology image are handled the same way."""
    return np.eye(3) if path is None else np.loadtxt(path, delimiter=",")


def validate_matrix(path, tif_path, xenium_px_um, scale_tol=MATRIX_SCALE_TOL):
    """Sanity-check a 3x3 affine CSV against the data. Returns a list of warning
    strings (empty == OK).

    The affine's linear scale should equal the pixel-size ratio between the
    post-Xenium round image (read from `tif_path`'s PhysicalSizeX) and the
    Xenium morphology image. Nothing about the scale is hard-coded; if the
    round's PhysicalSizeX is missing the check is skipped rather than guessed.
    abs() on the determinant is deliberate: reflections are legitimate and
    common in Xenium Explorer matrices.
    """
    msgs = []
    try:
        M = np.loadtxt(path, delimiter=",")
    except Exception as e:
        return [f"could not read matrix {path}: {e}"]
    if M.shape != (3, 3) or not np.allclose(M[2], [0, 0, 1]):
        return [f"bad shape/last row in {path}"]
    scale = np.sqrt(abs(np.linalg.det(M[:2, :2])))

    try:
        post_px = tif_pixel_um(tif_path)
    except Exception as e:
        return msgs + [f"{os.path.basename(path)}: scale check skipped, could not "
                       f"read PhysicalSizeX from {os.path.basename(tif_path)}: {e} "
                       f"(matrix scale={scale:.4f})"]
    if post_px is None:
        return msgs + [f"{os.path.basename(path)}: scale check skipped, no "
                       f"PhysicalSizeX in {os.path.basename(tif_path)} "
                       f"(matrix scale={scale:.4f})"]
    if post_px <= 0 or xenium_px_um <= 0:
        return msgs + [f"{os.path.basename(path)}: scale check skipped, "
                       f"non-positive pixel size (post={post_px}, "
                       f"xenium={xenium_px_um})"]

    expected = post_px / xenium_px_um
    rel = abs(scale - expected) / expected
    if rel > scale_tol:
        msgs.append(f"{os.path.basename(path)}: matrix scale {scale:.4f} deviates "
                    f"{rel*100:.1f}% from expected {expected:.4f} "
                    f"(post {post_px} / xenium {xenium_px_um} um/px, "
                    f"tol {scale_tol*100:.0f}%)")
    return msgs


def scaled_inverse(M, dst_level, src_level=None):
    """(matrix, offset) in (row, col) order mapping MORPHOLOGY -> ALIGNED coords,
    for scipy.ndimage.affine_transform (which pulls: input_coord =
    matrix @ output_coord + offset). matrix.csv is (x, y) and maps aligned ->
    morph, so invert and swap axes.

    Both pyramids halve per level, so writing morphology level `dst_level` from
    aligned level `src_level` scales A by 2**(src-dst) and the translation by
    1/2**dst. src_level defaults to dst_level (equal pyramid depths); it differs
    when the aligned image has fewer levels than the morphology image and the
    coarsest available one has to stand in.
    """
    if src_level is None:
        src_level = dst_level
    A = M[:2, :2] * (2.0 ** (src_level - dst_level))
    t = M[:2, 2] / (2.0 ** dst_level)
    Ai = np.linalg.inv(A)
    ti = -Ai @ t
    mat = np.array([[Ai[1, 1], Ai[1, 0]], [Ai[0, 1], Ai[0, 0]]])  # xy -> yx
    off = np.array([ti[1], ti[0]])
    return mat, off


def _blocks(H, W, edge=BLOCK):
    return [
        (y, min(y + edge, H), x, min(x + edge, W))
        for y in range(0, H, edge)
        for x in range(0, W, edge)
    ]


def warp_into(dst, src, plane, mat, off, order=1, workers=8,
              combine="replace", invert_ref=None, log=print, quiet=False):
    """Fill dst (2-D, morphology grid) by pulling from src.plane block-wise.
    combine='max' merges with what is already in dst (multi-matrix
    compositing); 'replace' overwrites. invert_ref inverts the source values
    (ref - v) before warping, so brightfield tissue reads bright while pixels
    outside the aligned image stay 0 rather than flipping to white.
    """
    H, W = dst.shape[-2:]
    sH, sW = src.hw
    blocks = _blocks(H, W)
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
            sub = src.read(plane, iy0, iy1, ix0, ix1)
            if invert_ref is not None:
                sub = np.clip(invert_ref - sub.astype(np.int32), 0,
                              None).astype(sub.dtype)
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
        if not quiet and (done[0] % 20 == 0 or done[0] == len(blocks)):
            log(f"      block {done[0]}/{len(blocks)}")

    # tifffile decode and ndimage both release the GIL, so threads scale here
    with ThreadPoolExecutor(workers) as ex:
        list(ex.map(do_block, blocks))


def copy_into(dst, src, plane=0, workers=8):
    """Straight block copy for a plane already on the morphology grid."""
    H, W = dst.shape[-2:]

    def do_block(b):
        y0, y1, x0, x1 = b
        dst[y0:y1, x0:x1] = src.read(plane, y0, y1, x0, x1)

    with ThreadPoolExecutor(workers) as ex:
        list(ex.map(do_block, _blocks(H, W)))


# ----------------------------------------------------------------- channel plan

def build_plan(xenium_dir, rounds, inverts, level, log):
    """One entry per output channel, in output order: the morphology channels
    first, then each round's planes. Entries say where the pixels come from and
    how to get them onto the morphology grid.
    """
    mode, mfiles = morph_sources(xenium_dir)
    px_um = morph_pixel_um(mfiles[0], xenium_dir, log)
    mshapes = level_shapes(mfiles[0], is_ome=False)

    plan = []
    if mode == "multi":
        names = list(morph_channel_names(mfiles))
        for i, f in enumerate(mfiles):
            plan.append({"kind": "copy", "path": f, "is_ome": False,
                         "plane": 0, "name": names[i]})
    else:
        nplanes, pmode = plane_count(mfiles[0], is_ome=False)
        names = plane_names(mfiles[0], nplanes, pmode)
        for k in range(nplanes):
            plan.append({"kind": "copy", "path": mfiles[0], "is_ome": False,
                         "plane": k, "name": names[k]})
    n_morph = len(plan)
    log(f"morphology ({mode}) at level {level}: "
        f"{mshapes[level][-2:][1]} x {mshapes[level][-2:][0]} px, "
        f"{n_morph} channels ({px_um * 2 ** level:.4f} um/px)")

    for rname, tif, matrices in rounds:
        for mtx in (m for m in matrices if m):   # None == pre-aligned, nothing to check
            for msg in validate_matrix(mtx, tif, px_um):
                log(f"WARNING: round {rname}: {msg}")
        nplanes, pmode = plane_count(tif)
        pnames = plane_names(tif, nplanes, pmode)
        rgb = pmode == "sample" and nplanes == 3
        inverting = rname in inverts
        # the value range is needed to invert, and to put an RGB round's three
        # bands on one shared display window
        ref = value_range(tif) if (inverting or rgb) else None
        invert_ref = ref if inverting else None
        if inverting:
            log(f"round {rname}: inverting brightfield against {ref}")
        for k in range(nplanes):
            plan.append({
                "kind": "warp", "path": tif, "is_ome": True, "plane": k,
                "name": f"{rname}_{pnames[k]}", "matrices": matrices,
                "invert_ref": invert_ref, "round": rname, "rgb": rgb,
                # an RGB round is one image, not three unrelated channels:
                # independent per-band contrast destroys the neutral white point
                # and oversaturates the tissue, so pin all three to 0..ref and
                # tell convert_tissue.py to keep them through finalize. When
                # inverting, the round is an overlay rather than a true-colour
                # image, so per-band auto-contrast is the better default.
                "shared_window": (0, ref) if (rgb and not inverting) else None,
            })
        log(f"round {rname}: {nplanes} plane(s) {pnames} ({pmode}), "
            + ("pre-aligned (identity)" if matrices == [None]
               else f"{len(matrices)} matrix(es)"))

    return plan, mfiles, mshapes, px_um, n_morph


def channel_colors(plan):
    """Hex colors for the omero metadata: the first few morphology channels get
    the app's default palette, an RGB round gets its natural R/G/B so enabling
    all three reads as true color, everything else stays white.
    """
    colors = []
    for i, ch in enumerate(plan):
        if ch.get("rgb"):
            colors.append(RGB_COLORS[ch["plane"]])
        elif i < len(FIRST_COLORS):
            colors.append(FIRST_COLORS[i])
        else:
            colors.append("FFFFFF")
    return colors


# ---------------------------------------------------------------- zarr output

def write_zarr(out, plan, mshapes, px_um, base_level, nlevels, order, workers,
               min_free_gb, log):
    """OME-Zarr pyramid in the bioformats2raw layout, built level by level from
    the matching level of every source pyramid -- so peak memory is a few
    blocks and there is no full-size intermediate anywhere.
    """
    img_root = os.path.join(out, "0")
    os.makedirs(img_root, exist_ok=True)
    comp = numcodecs.Blosc(cname="lz4", clevel=5,
                           shuffle=numcodecs.Blosc.SHUFFLE)
    C = len(plan)
    shapes = {}  # path -> level shapes, so each source is probed once
    levels = list(range(base_level, min(base_level + nlevels, len(mshapes))))

    for L in levels:
        H, W = mshapes[L][-2:]
        path = os.path.join(img_root, str(L - base_level))
        if os.path.exists(path):
            shutil.rmtree(path)
        arr = zarr.open(path, mode="w", shape=(1, C, 1, H, W),
                        chunks=(1, 1, 1, ZARR_CHUNK, ZARR_CHUNK),
                        dtype="uint16", compressor=comp)
        log(f"level {L - base_level} (source level {L}): {W} x {H} x {C}ch")

        for ci, ch in enumerate(plan):
            free = free_gb(out)
            if free < min_free_gb:
                sys.exit(f"ABORT: only {free:.1f} GB free on {out}")
            if ch["path"] not in shapes:
                shapes[ch["path"]] = level_shapes(ch["path"], ch["is_ome"])
            src_level = min(L, len(shapes[ch["path"]]) - 1)
            tf, src = open_level(ch["path"], src_level, is_ome=ch["is_ome"])
            try:
                view = _ZView(arr, ci)
                if ch["kind"] == "copy":
                    copy_into(view, src, plane=ch["plane"], workers=workers)
                else:
                    for mi, mpath in enumerate(ch["matrices"]):
                        mat, off = scaled_inverse(load_matrix(mpath),
                                                  L, src_level)
                        warp_into(view, src, ch["plane"], mat, off,
                                  order=order, workers=workers,
                                  combine="replace" if mi == 0 else "max",
                                  invert_ref=ch["invert_ref"], log=log,
                                  quiet=True)
            finally:
                tf.close()
            if (ci + 1) % 10 == 0 or ci == C - 1:
                log(f"  {ci + 1}/{C} channels")
        log(f"level {L - base_level} done, {free_gb(out):.0f} GB free")

    write_ngff_metadata(out, plan, px_um, base_level, levels, log)


class _ZView:
    """2-D (y, x) view of one channel of a (t, c, z, y, x) zarr array, so the
    block copy/warp helpers can stay shape-agnostic."""

    def __init__(self, arr, ci):
        self.arr = arr
        self.ci = ci
        self.shape = arr.shape[-2:]

    def __getitem__(self, key):
        ys, xs = key
        return self.arr[0, self.ci, 0, ys, xs]

    def __setitem__(self, key, value):
        ys, xs = key
        self.arr[0, self.ci, 0, ys, xs] = value


def write_ngff_metadata(out, plan, px_um, base_level, levels, log):
    """The OME-NGFF metadata bioformats2raw would have written, so
    prep_xenium_data.py and the app read this zarr like any other.

    Contrast windows are placeholders: prep_xenium_data.py's
    finalize_zarr_metadata_and_thumbnail() recomputes them from the data and
    writes the thumbnail (convert_tissue.py does this for you). The exception
    is a true-colour RGB round, whose three bands are pinned to one shared
    window and flagged "preserveWindow" so that recompute leaves them alone.
    """
    img_root = os.path.join(out, "0")
    with open(os.path.join(out, ".zgroup"), "w") as f:
        json.dump({"zarr_format": 2}, f)
    with open(os.path.join(out, ".zattrs"), "w") as f:
        json.dump({"bioformats2raw.layout": 3}, f)
    with open(os.path.join(img_root, ".zgroup"), "w") as f:
        json.dump({"zarr_format": 2}, f)
    axes = [{"name": "t", "type": "time"},
            {"name": "c", "type": "channel"},
            {"name": "z", "type": "space"},
            {"unit": "micrometer", "name": "y", "type": "space"},
            {"unit": "micrometer", "name": "x", "type": "space"}]
    datasets = [
        {"path": str(L - base_level),
         "coordinateTransformations": [
             {"scale": [1.0, 1.0, 1.0, px_um * 2 ** L, px_um * 2 ** L],
              "type": "scale"}]}
        for L in levels
    ]
    colors = channel_colors(plan)
    channels = []
    for i, ch in enumerate(plan):
        lo, hi = ch.get("shared_window") or (0, None)
        entry = {"active": i < N_ACTIVE, "coefficient": 1.0, "color": colors[i],
                 "family": "linear", "inverted": False, "label": ch["name"],
                 "window": {"min": lo, "max": hi if hi else 65535,
                            "start": lo, "end": hi if hi else 4000}}
        if ch.get("shared_window"):
            entry["preserveWindow"] = True
        channels.append(entry)
    with open(os.path.join(img_root, ".zattrs"), "w") as f:
        json.dump({"multiscales": [{"name": "Image0", "axes": axes,
                                    "datasets": datasets, "version": "0.4"}],
                   "omero": {"version": "0.4", "name": "Tissue Image",
                             "channels": channels}}, f, indent=2)
    log(f"wrote NGFF metadata for {len(plan)} channels")


# ---------------------------------------------------------------- tiff output

def downsample_into(dst, src, workers=8):
    """2x2 mean from src (C, H, W) into dst (C, H//2, W//2), block-wise.

    Block-wise on purpose: `src.astype(np.float32)` over a whole level is
    ~209 GiB for a 38 x 27328 x 54002 merge.
    """
    C = src.shape[0]
    dH, dW = dst.shape[-2:]
    jobs = [(c, y0, y1, x0, x1)
            for c in range(C)
            for y0, y1, x0, x1 in _blocks(dH, dW, DBLOCK)]

    def do(j):
        c, y0, y1, x0, x1 = j
        s = np.asarray(src[c, 2 * y0:2 * y1, 2 * x0:2 * x1]).astype(np.float32)
        v = s.reshape(y1 - y0, 2, x1 - x0, 2).mean(axis=(1, 3))
        dst[c, y0:y1, x0:x1] = v.astype(dst.dtype)

    with ThreadPoolExecutor(workers) as ex:
        list(ex.map(do, jobs))


def write_pyramid(out, base, names, px_um, compression="zlib", log=print,
                  tmpdir=None, workers=8):
    C, H, W = base.shape
    nlevels = max(1, int(np.floor(np.log2(max(H, W) / TILE))) + 1)
    tmpdir = tmpdir or os.path.dirname(os.path.abspath(out))
    log(f"  writing {out}  {C}x{H}x{W} {base.dtype}, {nlevels} levels")
    opts = dict(tile=(TILE, TILE), compression=compression,
                photometric="minisblack")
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
        cur, cur_tmp = base, None
        for lvl in range(1, nlevels):
            nH, nW = cur.shape[1] // 2, cur.shape[2] // 2
            nxt_tmp = os.path.join(tmpdir, f".pyr{lvl}_{os.getpid()}.dat")
            nxt = np.memmap(nxt_tmp, dtype=base.dtype, mode="w+",
                            shape=(C, nH, nW))
            downsample_into(nxt, cur, workers=workers)
            nxt.flush()
            log(f"    level {lvl} {nxt.shape}")
            tw.write(nxt, subfiletype=1, **opts)
            del cur
            if cur_tmp:
                os.remove(cur_tmp)
            cur, cur_tmp = nxt, nxt_tmp
        del cur
        if cur_tmp:
            os.remove(cur_tmp)


def write_tiff(out, plan, mshapes, px_um, level, order, workers, tmpdir,
               compression, log):
    H, W = mshapes[level][-2:]
    C = len(plan)
    names = [ch["name"] for ch in plan]
    tmpdir = tmpdir or os.path.dirname(os.path.abspath(out))
    tmp = os.path.join(tmpdir, f".merge_{os.getpid()}.dat")
    log(f"scratch: {tmp} ({C * H * W * 2 / 2**30:.1f} GiB)")
    base = np.memmap(tmp, dtype=np.uint16, mode="w+", shape=(C, H, W))
    try:
        shapes = {}
        for ci, ch in enumerate(plan):
            if ch["path"] not in shapes:
                shapes[ch["path"]] = level_shapes(ch["path"], ch["is_ome"])
            src_level = min(level, len(shapes[ch["path"]]) - 1)
            tf, src = open_level(ch["path"], src_level, is_ome=ch["is_ome"])
            try:
                if ch["kind"] == "copy":
                    log(f"  copying {os.path.basename(ch['path'])}"
                        f"[{ch['plane']}] -> channel {ci} ({ch['name']})")
                    copy_into(base[ci], src, plane=ch["plane"], workers=workers)
                else:
                    for mi, mpath in enumerate(ch["matrices"]):
                        mat, off = scaled_inverse(load_matrix(mpath),
                                                  level, src_level)
                        combine = "replace" if mi == 0 else "max"
                        log(f"  warping {ch['name']} (matrix {mi + 1}/"
                            f"{len(ch['matrices'])}, {combine}) -> channel {ci}")
                        warp_into(base[ci], src, ch["plane"], mat, off,
                                  order=order, workers=workers, combine=combine,
                                  invert_ref=ch["invert_ref"], log=log)
            finally:
                tf.close()
        base.flush()
        write_pyramid(out, base, names, px_um * 2 ** level,
                      compression=compression, log=log, tmpdir=tmpdir,
                      workers=workers)
    finally:
        del base
        if os.path.exists(tmp):
            os.remove(tmp)


# ------------------------------------------------------------------------- main

def free_gb(path):
    while path and not os.path.exists(path):
        path = os.path.dirname(path)
    st = os.statvfs(path or ".")
    return st.f_bavail * st.f_frsize / 2**30


def parse_round(spec):
    """'NAME=TIF[=MATRIX[,MATRIX2]]' -> (name, tif, [matrices]).

    No matrix means the image is already on the morphology pixel grid
    (e.g. exported pre-aligned): matrices is [None], the identity."""
    parts = spec.split("=")
    if len(parts) not in (2, 3):
        raise argparse.ArgumentTypeError(
            f"--round must be NAME=TIF[=MATRIX[,MATRIX2]]: {spec!r}")
    name, tif = parts[0], parts[1]
    matrices = parts[2].split(",") if len(parts) == 3 and parts[2] else [None]
    for p in [tif] + [m for m in matrices if m]:
        if not os.path.exists(p):
            raise argparse.ArgumentTypeError(f"not found: {p}")
    return name, tif, matrices


def build_parser():
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--xenium-dir", required=True,
                    help="extracted xenium run dir (holding either a "
                         "morphology_focus/ directory or a single "
                         "morphology_focus.ome.tif)")
    ap.add_argument("--round", dest="rounds", action="append", default=[],
                    type=parse_round, metavar="NAME=TIF[=MATRIX[,MATRIX2]]",
                    help="a post-Xenium round; no matrix = already aligned to "
                         "the morphology grid; repeat for several rounds")
    ap.add_argument("--invert", action="append", default=[], metavar="NAME",
                    help="invert this round's pixels so dark brightfield tissue "
                         "reads bright, which composites well over fluorescence "
                         "channels. For an RGB round this yields a colour "
                         "NEGATIVE (H&E nuclei turn green), so leave it off when "
                         "you want true-colour H&E. Repeatable.")
    ap.add_argument("--out", required=True,
                    help="output path; *.zarr writes OME-Zarr the app reads "
                         "directly, *.ome.tif writes a pyramidal OME-TIFF")
    ap.add_argument("--level", type=int, default=0,
                    help="morphology pyramid level to work at; 0 = full res "
                         "(default)")
    ap.add_argument("--levels", type=int, default=0,
                    help="zarr only: how many pyramid levels to write from "
                         "--level down; 0 = all (default)")
    ap.add_argument("--order", type=int, default=1,
                    help="warp interpolation: 1=bilinear (default), 3=cubic")
    ap.add_argument("--workers", type=int, default=min(16, os.cpu_count() or 8))
    ap.add_argument("--compression", default="zlib",
                    help="tiff only: 'zlib', 'lzw', or 'none'")
    ap.add_argument("--tmpdir", default=None,
                    help="tiff only: scratch memmap dir (default: dir of --out)")
    ap.add_argument("--min-free-gb", type=float, default=4.0,
                    help="abort if free space on the output filesystem drops "
                         "below this (default: 4)")
    return ap


def main(argv=None):
    a = build_parser().parse_args(argv)
    t_start = time.time()

    def log(m):
        print(f"[{time.time() - t_start:6.1f}s] {m}", flush=True)

    unknown = set(a.invert) - {r[0] for r in a.rounds}
    if unknown:
        sys.exit(f"--invert names no such round: {sorted(unknown)}")

    plan, mfiles, mshapes, px_um, n_morph = build_plan(
        a.xenium_dir, a.rounds, set(a.invert), a.level, log)
    log(f"channels ({len(plan)}): {[ch['name'] for ch in plan]}")

    is_zarr = a.out.rstrip("/").endswith(".zarr")
    os.makedirs(os.path.dirname(os.path.abspath(a.out)) or ".", exist_ok=True)
    if is_zarr:
        nlevels = a.levels or len(mshapes)
        write_zarr(a.out, plan, mshapes, px_um, a.level, nlevels, a.order,
                   a.workers, a.min_free_gb, log)
        log(f"done -> {a.out}")
    else:
        write_tiff(a.out, plan, mshapes, px_um, a.level, a.order, a.workers,
                   a.tmpdir, None if a.compression == "none" else a.compression,
                   log)
        log(f"done -> {a.out} ({os.path.getsize(a.out) / 2**30:.2f} GiB)")


if __name__ == "__main__":
    main()
