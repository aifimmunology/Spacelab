#!/usr/bin/env python3
"""Validate a *_app_ready directory against the app's on-disk contract.

Answers "will this load in the app, and if not, which file is wrong" without
starting the app. Checks the same invariants as
tests/fixtures/FIXTURE_CONTRACT.md (which is derived from the loaders), but
against arbitrary converted output rather than the committed fixture.

Stdlib only, and it reads .zattrs/.zarray JSON rather than opening the arrays,
so it runs in any Python (no zarr, no numpy) and stays fast on a 1M-cell
tissue: nothing but the first chunk of two arrays is ever decompressed.

  python check_app_ready.py <dir>_app_ready [--tissue UUID ...] [--quiet]

Exit status is 1 if any ERROR was found, else 0. WARNs are things the app
tolerates (an image-only tissue has no cells; a run with no transcripts.parquet
has no transcripts group) -- read them, don't ignore them.
"""

import argparse
import json
import os
import struct
import sys
import zlib

ZARR_SUFFIX = "-spatial-viz.zarr"
MANIFEST = "tissue-set-manifest.json"
# the app hardcodes this; see FIXTURE_CONTRACT.md "Units"
UM_PER_PX = 0.2125
# both in-browser readers (viv for the image, zarrita for cells/transcripts)
SAFE_COMPRESSORS = {None, "zlib", "gzip", "blosc"}
# the merge writes big-endian uint16, the fixture little-endian; both load
OK_DTYPES = {"|u1", "<u1", ">u1", "<u2", ">u2", "|u2"}


class Report:
    def __init__(self, quiet=False):
        self.quiet, self.errors, self.warnings = quiet, [], []
        self._scope = ""

    def scope(self, name):
        self._scope = name

    def error(self, msg):
        self.errors.append(f"{self._scope}: {msg}")
        print(f"  ERROR {msg}")

    def warn(self, msg):
        self.warnings.append(f"{self._scope}: {msg}")
        print(f"  WARN  {msg}")

    def ok(self, msg):
        if not self.quiet:
            print(f"  ok    {msg}")


def read_json(path, default=None):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def zarray(path):
    """The .zarray of a zarr v2 array directory, or None if it isn't one."""
    return read_json(os.path.join(path, ".zarray"))


def first_chunk_floats(arr_dir, limit=4096):
    """Decode the first chunk of a float32 array to a list of Python floats.

    Only used for the coordinate-units sanity check, so any failure (a blosc
    compressor we can't decode without numcodecs, a missing first chunk) is a
    silent skip rather than a finding -- this is a cheap extra, not a gate.
    """
    meta = zarray(arr_dir)
    if not meta or meta.get("dtype") not in ("<f4", "float32"):
        return None
    comp = (meta.get("compressor") or {}).get("id")
    if comp not in (None, "zlib", "gzip"):
        return None
    sep = meta.get("dimension_separator", ".")
    key = sep.join("0" for _ in meta["shape"])
    try:
        with open(os.path.join(arr_dir, key), "rb") as f:
            raw = f.read()
        if comp == "zlib":
            raw = zlib.decompress(raw)
        elif comp == "gzip":
            raw = zlib.decompress(raw, 31)
        n = min(len(raw) // 4, limit)
        return list(struct.unpack(f"<{n}f", raw[: n * 4]))
    except (OSError, zlib.error, struct.error):
        return None


# ------------------------------------------------------------------- image

def check_image(root, rep):
    """The image is the one hard requirement: with no loadable pyramid the app
    never leaves the loading screen. Returns the full-res (H, W) in pixels."""
    img = os.path.join(root, "0")
    attrs = read_json(os.path.join(img, ".zattrs"))
    if attrs is None:
        rep.error("no image group at 0/.zattrs — the app will hang on the loading screen")
        return None
    multiscales = attrs.get("multiscales") or []
    if not multiscales:
        rep.error("0/.zattrs has no 'multiscales'")
        return None
    ms = multiscales[0]

    axes = [a.get("name") for a in ms.get("axes") or []]
    if axes != ["t", "c", "z", "y", "x"]:
        rep.error(f"axes are {axes}, must be ['t','c','z','y','x'] (viv reads 5-D TCZYX)")

    datasets = [d.get("path") for d in ms.get("datasets") or []]
    if not datasets:
        rep.error("multiscales[0] lists no datasets")
        return None

    shape0 = None
    for path in datasets:
        arr = os.path.join(img, str(path))
        meta = zarray(arr)
        if meta is None:
            rep.error(f"pyramid level {path!r} is listed in .zattrs but 0/{path}/.zarray is missing")
            continue
        if meta.get("zarr_format") != 2:
            rep.error(f"level {path!r} is zarr v{meta.get('zarr_format')}; viv reads v2 only")
        shape = meta.get("shape") or []
        if len(shape) != 5 or shape[0] != 1 or shape[2] != 1:
            rep.error(f"level {path!r} shape {shape} — must be 5-D [1, C, 1, H, W]")
        elif shape0 is None:
            shape0 = shape
        if meta.get("dtype") not in OK_DTYPES:
            rep.warn(f"level {path!r} dtype {meta.get('dtype')!r}; the pipeline writes uint16")
        comp = (meta.get("compressor") or {}).get("id")
        if comp not in SAFE_COMPRESSORS:
            rep.error(f"level {path!r} compressor {comp!r} — browsers can read only "
                      f"{sorted(c for c in SAFE_COMPRESSORS if c)} or none")

    channels = (attrs.get("omero") or {}).get("channels") or []
    if not channels:
        rep.error("0/.zattrs has no omero.channels — the channel controls need them")
    elif shape0 and len(channels) != shape0[1]:
        rep.error(f"{len(channels)} omero channel(s) but the array has C={shape0[1]}")
    for i, ch in enumerate(channels):
        window = ch.get("window") or {}
        missing = [k for k in ("min", "max", "start", "end") if k not in window]
        if missing:
            rep.error(f"channel {i} ({ch.get('label')!r}) window is missing {missing}")
    if channels and shape0 and len(channels) == shape0[1]:
        rep.ok(f"image {shape0[4]}x{shape0[3]} px, {len(datasets)} level(s), "
               f"{len(channels)} channel(s)")
    return (shape0[3], shape0[4]) if shape0 else None


# ------------------------------------------------------------------- cells

def check_cells(root, rep, image_hw):
    cells = os.path.join(root, "cells")
    if not os.path.isdir(cells):
        rep.warn("no cells/ group — image-only tissue (fine for e.g. CellDIVE; "
                 "wrong if you expected segmentation)")
        return
    attrs = read_json(os.path.join(cells, ".zattrs"))
    if attrs is None:
        rep.error("cells/ exists but has no .zattrs")
        return

    n_cells = attrs.get("number_cells")
    offset = attrs.get("polygon_offset")
    if n_cells is None:
        rep.error("cells/.zattrs has no 'number_cells' — the Data info tab throws without it")
    if attrs.get("major_version") != 6:
        rep.warn(f"cells major_version {attrs.get('major_version')!r}; the app expects 6 "
                 "(it warns but still loads)")
    if offset is None:
        rep.error("cells/.zattrs has no 'polygon_offset'")
    elif offset % 2:
        rep.error(f"polygon_offset {offset} is odd — it counts floats (2 per vertex)")

    # every per-cell array is indexed against the polygon array, so its length
    # -- not number_cells -- is the count that actually renders
    drawn = None
    verts = os.path.join(cells, "uns", "polygon_vertices")
    meta = zarray(verts)
    if meta is None:
        rep.error("cells/uns/polygon_vertices is missing — cells cannot be drawn")
    else:
        if meta.get("dtype") not in ("<f4", ">f4", "float32"):
            rep.error(f"polygon_vertices dtype {meta.get('dtype')!r}, must be float32")
        shape = meta.get("shape") or []
        if len(shape) != 1:
            rep.error(f"polygon_vertices shape {shape} — must be 1-D [x0,y0,x1,y1,…]")
        elif offset:
            if shape[0] % offset:
                rep.error(f"polygon_vertices has {shape[0]} floats, not a multiple of "
                          f"polygon_offset {offset} — the last cell is truncated")
            drawn = shape[0] // offset
            rep.ok(f"{drawn} cells drawn, {offset // 2} vertices each")
            if n_cells is not None and drawn != n_cells:
                # prep drops cells absent from the labels CSV but keeps the
                # pre-filter count in the attrs; only the info tab is affected
                rep.warn(f"number_cells says {n_cells} but {drawn} cells have polygons "
                         f"({n_cells - drawn:+d}) — the Data info tab will report the "
                         "wrong count")
        # microns vs pixels is the classic conversion trap: the app multiplies
        # these by 1/0.2125, so pixel-valued polygons land ~4.7x off the image
        coords = first_chunk_floats(verts)
        if coords and image_hw:
            span_um = max(image_hw) * UM_PER_PX
            hi = max(abs(c) for c in coords)
            if hi > span_um * 1.5:
                rep.error(f"polygon coordinates reach {hi:.0f} but the image spans only "
                          f"{span_um:.0f} µm — these look like PIXELS, not microns")

    dropdown = [c for c in attrs.get("annotation_dropdown_options") or [] if c != "None"]
    if not dropdown:
        rep.warn("cells/.zattrs has no annotation_dropdown_options — no cell annotations "
                 "will be selectable")
    for col in dropdown:
        col_dir = os.path.join(cells, "obs", col)
        if not os.path.isdir(col_dir):
            rep.error(f"obs column {col!r} is offered in the dropdown but cells/obs/{col} "
                      "does not exist")
            continue
        col_attrs = read_json(os.path.join(col_dir, ".zattrs"), {})
        if "categories" in col_attrs:
            col_meta = zarray(os.path.join(col_dir, "codes"))
            if col_meta is None:
                rep.error(f"categorical obs {col!r} has .zattrs.categories but no codes array")
        else:
            col_meta = zarray(col_dir)
            if col_meta is None:
                rep.error(f"obs {col!r} is neither a categorical group nor a plain array")
        if col_meta and drawn is not None:
            got = (col_meta.get("shape") or [None])[0]
            if got != drawn:
                rep.error(f"obs {col!r} has {got} values but {drawn} cells are drawn — "
                          "the annotation is applied by index, so every cell after the "
                          "first gap gets the wrong color")

    x_meta = zarray(os.path.join(cells, "X"))
    genes = attrs.get("X_gene_names") or []
    if x_meta and genes:
        shape = x_meta.get("shape") or []
        if len(shape) != 2:
            rep.error(f"X shape {shape} — must be 2-D (cells, genes)")
        elif shape[1] != len(genes):
            rep.error(f"X has {shape[1]} columns but X_gene_names lists {len(genes)} genes "
                      "— the gene picker slices X by column, so it would read the wrong gene")
        elif drawn is not None and shape[0] != drawn:
            rep.error(f"X has {shape[0]} rows but {drawn} cells are drawn — "
                      "'view as counts' would color the wrong cells")
    elif genes and not x_meta:
        rep.warn("X_gene_names is set but there is no X matrix — per-gene cell coloring "
                 "will be unavailable")


# -------------------------------------------------------------- transcripts

def check_transcripts(root, rep, image_hw):
    tx = os.path.join(root, "transcripts")
    if not os.path.isdir(tx):
        rep.warn("no transcripts/ group — the app hides the transcripts layer "
                 "(expected when the run had no transcripts.parquet)")
        return
    attrs = read_json(os.path.join(tx, ".zattrs"))
    if attrs is None:
        rep.error("transcripts/ exists but has no .zattrs")
        return
    for key in ("number_genes", "number_rnas"):
        if key not in attrs:
            rep.error(f"transcripts/.zattrs has no {key!r} — the Data info tab throws without it")
    n_genes = attrs.get("number_genes")

    pos_attrs = read_json(os.path.join(tx, "positions", ".zattrs"))
    if pos_attrs is None:
        rep.error("transcripts/positions/.zattrs is missing — it is fetched as a literal URL, "
                  "so it must exist on disk even if empty attrs would do")
        return
    names = pos_attrs.get("gene_names") or []
    if not names:
        rep.error("positions/.zattrs has no 'gene_names'")
    elif n_genes is not None and len(names) != n_genes:
        rep.error(f"positions/.zattrs lists {len(names)} gene_names but number_genes is {n_genes} "
                  "— the gene picker indexes by position, so this selects the wrong gene")

    bad_pos, bad_q = 0, 0
    for i in range(len(names)):
        p = zarray(os.path.join(tx, "positions", str(i)))
        if p is None:
            bad_pos += 1
            continue
        shape = p.get("shape") or []
        if len(shape) != 2 or shape[1] != 2:
            rep.error(f"positions/{i} ({names[i]}) shape {shape} — must be 2-D (N, 2); "
                      "a flat array breaks the worker")
        q = zarray(os.path.join(tx, "q_scores", str(i)))
        if q is None:
            bad_q += 1
        elif len(shape) == 2 and (q.get("shape") or [None])[0] != shape[0]:
            rep.error(f"q_scores/{i} has {q.get('shape')} points, positions/{i} has {shape[0]}")
    if bad_pos:
        rep.error(f"{bad_pos} gene(s) named in positions/.zattrs have no positions array")
    if bad_q:
        rep.error(f"{bad_q} gene(s) have positions but no q_scores — the quality filter "
                  "drops everything without a score")
    if names and not bad_pos and not bad_q:
        rep.ok(f"{len(names)} gene(s), {attrs.get('number_rnas')} transcripts")

    coords = first_chunk_floats(os.path.join(tx, "positions", "0"))
    if coords and image_hw:
        span_um = max(image_hw) * UM_PER_PX
        worst = max(abs(c) for c in coords)
        if worst > span_um * 1.5:
            rep.error(f"transcript coordinates reach {worst:.0f} but the image spans "
                      f"{span_um:.0f} µm — these look like PIXELS, not microns")

    dens = os.path.join(tx, "density", "gene")
    d_attrs = read_json(os.path.join(dens, ".zattrs"))
    if d_attrs is None:
        rep.warn("no transcripts/density/gene — the blended-heatmap ('Paired') mode "
                 "will have nothing to show")
        return
    rows, d_names = d_attrs.get("rows"), d_attrs.get("gene_names") or []
    indptr = zarray(os.path.join(dens, "indptr"))
    if rows and d_names and indptr:
        expected = len(d_names) * rows + 1
        got = (indptr.get("shape") or [None])[0]
        if got != expected:
            rep.error(f"density indptr is {got}, expected n_genes*rows+1 = {expected} "
                      "(genes are stacked vertically in one CSR grid)")


# ------------------------------------------------------------ misc per-tissue

def check_supporting(root, rep):
    panel = read_json(os.path.join(root, "gene_panel.json"))
    if panel is None:
        rep.warn("no gene_panel.json — the Data info tab fetches it with no catch")
    else:
        p = (panel.get("payload") or {}).get("panel") or {}
        c = (panel.get("payload") or {}).get("chemistry") or {}
        missing = [k for k in ("species", "tissue", "num_gene_targets") if k not in p]
        if missing or "version" not in c:
            rep.warn(f"gene_panel.json is missing payload.panel{missing} "
                     f"{'and payload.chemistry.version' if 'version' not in c else ''}".strip())
    if not os.path.exists(os.path.join(root, "thumbnail.png")):
        rep.warn("no thumbnail.png — the landing-page card will render without an image")
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if not d.startswith(".")]
        if "zarr.json" in filenames:
            rel = os.path.relpath(dirpath, root)
            rep.error(f"{rel}/zarr.json — this is zarr v3; the app reads v2 only "
                      "(.zgroup/.zattrs/.zarray)")
            break


def check_manifest_entry(uuid, entry, rep):
    if not isinstance(entry, dict):
        rep.error(f"manifest entry for {uuid} is {type(entry).__name__}, expected an object")
        return
    if not entry.get("majorLabel") and not entry.get("tissueID"):
        rep.warn("manifest entry has no majorLabel — the card heading falls back to the uuid")
    if "nCells" in entry and not isinstance(entry["nCells"], str):
        rep.warn(f"nCells is {entry['nCells']!r}; the card renders it as a string")
    for row in entry.get("sampleInfo") or []:
        if not isinstance(row, dict) or not row.get("label"):
            rep.warn(f"sampleInfo row {row!r} has no 'label' and will be skipped")
    for col, spec in (entry.get("customColors") or {}).items():
        colors = (spec or {}).get("colors")
        if spec.get("continuous") and isinstance(colors, list) and len(colors) < 2:
            rep.warn(f"customColors[{col!r}] is continuous with {len(colors)} stop(s); "
                     "it needs >= 2 or it falls back to viridis")


# -------------------------------------------------------------------- main

def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("data_dir", help="a *_app_ready directory (what DATA_DIR points at)")
    ap.add_argument("--tissue", nargs="+", help="check only these manifest keys")
    ap.add_argument("--quiet", action="store_true", help="findings only, no ok lines")
    a = ap.parse_args()

    data_dir = os.path.abspath(os.path.expanduser(a.data_dir))
    rep = Report(a.quiet)
    rep.scope(MANIFEST)

    manifest = read_json(os.path.join(data_dir, MANIFEST))
    if manifest is None:
        print(f"ERROR {data_dir}/{MANIFEST} is missing or unreadable — the app lists "
              "no tissues without it")
        return 1
    if not isinstance(manifest, dict):
        print(f"ERROR {MANIFEST} is a {type(manifest).__name__}; it must be an object "
              "keyed by dataset uuid")
        return 1

    on_disk = {d[: -len(ZARR_SUFFIX)] for d in os.listdir(data_dir) if d.endswith(ZARR_SUFFIX)}
    print(f"{data_dir}\n{len(manifest)} tissue(s) in the manifest, "
          f"{len(on_disk)} on disk\n")
    for orphan in sorted(on_disk - set(manifest)):
        rep.error(f"{orphan}{ZARR_SUFFIX} is on disk but not in the manifest — "
                  "the app will never request it")
    for missing in sorted(set(manifest) - on_disk):
        rep.error(f"manifest key {missing!r} has no {missing}{ZARR_SUFFIX} directory")

    keys = [k for k in manifest if not a.tissue or k in (a.tissue or [])]
    if a.tissue:
        for unknown in set(a.tissue) - set(manifest):
            rep.scope(MANIFEST)
            rep.error(f"--tissue {unknown!r} is not in the manifest")
    for uuid in keys:
        root = os.path.join(data_dir, f"{uuid}{ZARR_SUFFIX}")
        label = (manifest[uuid] or {}).get("majorLabel") if isinstance(manifest[uuid], dict) else None
        print(f"\n== {uuid}" + (f"  ({label})" if label and label != uuid else ""))
        rep.scope(uuid)
        if not os.path.isdir(root):
            continue
        check_manifest_entry(uuid, manifest[uuid], rep)
        image_hw = check_image(root, rep)
        check_cells(root, rep, image_hw)
        check_transcripts(root, rep, image_hw)
        check_supporting(root, rep)

    print(f"\n=== {len(rep.errors)} error(s), {len(rep.warnings)} warning(s) ===")
    if rep.errors:
        print("The app will not load this correctly until the errors are fixed.")
    elif rep.warnings:
        print("Loadable. Read the warnings — each one is a feature that will be missing.")
    else:
        print("Contract satisfied.")
    return 1 if rep.errors else 0


if __name__ == "__main__":
    sys.exit(main())
