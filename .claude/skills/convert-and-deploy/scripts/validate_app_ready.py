#!/usr/bin/env python3
"""Validate a spatial-data-explorer *_app_ready directory before serving or uploading.

    python3 validate_app_ready.py /path/to/pipeline_data_app_ready [--json] [--quiet]

Checks the on-disk contract the app actually reads (the authority is
tests/fixtures/FIXTURE_CONTRACT.md): manifest <-> zarr pairing, zarr v2 only, the
5-D uint16 image pyramid, cells/transcripts attributes and array shapes, and
gene_panel.json.

Stdlib only - no numpy, no zarr - so it runs in any interpreter, including inside
the prep container. Exit 1 if there are ERRORs, 0 otherwise (WARNs are judgment
calls: an image-only CellDIVE tissue legitimately has no cells/ or transcripts/).
"""

import argparse
import json
import os

SUFFIX = "-spatial-viz.zarr"
OK_COMPRESSORS = {"zlib", "gzip", "blosc", "lz4", None}
UINT16 = {"<u2", ">u2", "|u2", "uint16"}
FLOAT32 = {"<f4", ">f4", "|f4", "float32"}
EXPECTED_AXES = ["t", "c", "z", "y", "x"]
EXAMPLES = 5          # per-class cap on repeated per-gene / per-column findings


class Report:
    def __init__(self):
        self.errors, self.warnings = [], []

    def error(self, where, msg):
        self.errors.append(f"{where}: {msg}")

    def warn(self, where, msg):
        self.warnings.append(f"{where}: {msg}")


def read_json(path):
    """-> (obj, error_message)."""
    if not os.path.exists(path):
        return None, "missing"
    try:
        with open(path) as f:
            return json.load(f), None
    except (OSError, ValueError) as exc:
        return None, f"unreadable ({exc})"


def zarray(path):
    """Read the .zarray of a zarr array directory."""
    return read_json(os.path.join(path, ".zarray"))


def check_array(R, where, path, *, ndim=None, dtypes=None, shape=None, label=""):
    """Validate one zarr v2 array directory. Returns its .zarray dict or None."""
    meta, err = zarray(path)
    if err:
        R.error(where, f"{label or path} .zarray {err}")
        return None
    if meta.get("zarr_format") != 2:
        R.error(where, f"{label} zarr_format={meta.get('zarr_format')}; the app reads v2 only")
    if ndim is not None and len(meta.get("shape", [])) != ndim:
        R.error(where, f"{label} shape {meta.get('shape')} is not {ndim}-D")
    if dtypes and meta.get("dtype") not in dtypes:
        R.error(where, f"{label} dtype {meta.get('dtype')!r}, expected one of {sorted(dtypes)}")
    if shape is not None and list(meta.get("shape", [])) != list(shape):
        R.error(where, f"{label} shape {meta.get('shape')}, expected {list(shape)}")
    comp = meta.get("compressor")
    comp_id = comp.get("id") if isinstance(comp, dict) else None
    if comp_id not in OK_COMPRESSORS:
        R.error(where, f"{label} compressor {comp_id!r} cannot be read in the browser "
                       "(use zlib, gzip, blosc, or none)")
    return meta


def check_v3_stores(R, where, tissue_dir):
    for dirpath, dirnames, filenames in os.walk(tissue_dir):
        if "zarr.json" in filenames:
            rel = os.path.relpath(dirpath, tissue_dir)
            R.error(where, f"zarr v3 store found at {rel}/zarr.json; the app's readers are v2 only")
            return
        dirnames[:] = [d for d in dirnames if not d.startswith(".")]


# --------------------------------------------------------------------- image

def check_image(R, where, tissue_dir):
    """The image pyramid is the one hard requirement: no image, no app."""
    img_dir = os.path.join(tissue_dir, "0")
    if not os.path.isdir(img_dir):
        R.error(where, "no image pyramid at 0/ - the app never leaves the loading screen "
                       "without a loadable image")
        return None

    attrs, err = read_json(os.path.join(img_dir, ".zattrs"))
    if err:
        R.error(where, f"0/.zattrs {err}")
        return None

    multiscales = attrs.get("multiscales")
    if not isinstance(multiscales, list) or not multiscales:
        R.error(where, "0/.zattrs has no multiscales list")
        return None
    ms = multiscales[0]

    axes = [a.get("name") for a in ms.get("axes", []) if isinstance(a, dict)]
    if axes != EXPECTED_AXES:
        R.error(where, f"multiscales axes {axes}, expected {EXPECTED_AXES}")

    datasets = [d.get("path") for d in ms.get("datasets", []) if isinstance(d, dict)]
    if not datasets:
        R.error(where, "multiscales[0].datasets is empty")
    n_channels = None
    for i, rel in enumerate(datasets):
        meta = check_array(R, where, os.path.join(img_dir, str(rel)),
                           ndim=5, dtypes=UINT16, label=f"0/{rel}")
        if meta is None:
            continue
        shape = meta.get("shape", [])
        if len(shape) == 5:
            if shape[0] != 1 or shape[2] != 1:
                R.error(where, f"0/{rel} shape {shape}; expected [1, C, 1, H, W]")
            if i == 0:
                n_channels = shape[1]
        chunks = meta.get("chunks", [])
        if len(chunks) == 5 and (chunks[3] > 1024 or chunks[4] > 1024):
            R.warn(where, f"0/{rel} chunks {chunks}; prep writes 256x256 tiles")

    omero = attrs.get("omero") or {}
    channels = omero.get("channels")
    if not isinstance(channels, list) or not channels:
        R.error(where, "0/.zattrs has no omero.channels; channel names and contrast come "
                       "from there")
        return None
    if n_channels is not None and len(channels) != n_channels:
        R.error(where, f"omero.channels has {len(channels)} entries but level 0 has "
                       f"{n_channels} channels")
    for ci, ch in enumerate(channels):
        if not isinstance(ch, dict):
            R.error(where, f"omero.channels[{ci}] is not an object")
            continue
        if not ch.get("label"):
            R.warn(where, f"omero.channels[{ci}] has no label; manifest contrast overrides "
                          "are matched by label")
        win = ch.get("window") or {}
        missing = [k for k in ("min", "max", "start", "end") if k not in win]
        if missing:
            R.error(where, f"omero.channels[{ci}] window missing {missing}")
    return [ch.get("label") for ch in channels if isinstance(ch, dict)]


# --------------------------------------------------------------------- cells

def obs_column_length(R, where, col_dir, name):
    """Length of one obs column, and whether it is categorical. (None, _) if unreadable."""
    cat_attrs, cat_err = read_json(os.path.join(col_dir, ".zattrs"))
    is_categorical = not cat_err and isinstance(cat_attrs, dict) and "categories" in cat_attrs
    if is_categorical:
        if not isinstance(cat_attrs["categories"], list):
            R.error(where, f"cells/obs/{name}/.zattrs categories is not a list")
        codes = os.path.join(col_dir, "codes")
        if not os.path.isdir(codes):
            R.error(where, f"cells/obs/{name} is categorical but has no codes array")
            return None, True
        meta = check_array(R, where, codes, ndim=1, label=f"cells/obs/{name}/codes")
    elif os.path.exists(os.path.join(col_dir, ".zarray")):
        meta = check_array(R, where, col_dir, ndim=1, label=f"cells/obs/{name}")
    else:
        R.error(where, f"cells/obs/{name} is neither a categorical group "
                       "(.zattrs categories + codes) nor a plain array")
        return None, False
    shape = (meta or {}).get("shape") or []
    return (shape[0] if len(shape) == 1 else None), is_categorical


def check_cells(R, where, tissue_dir):
    """-> (obs column names, n_obs, number_cells attr); (None, None, None) with no cells/.

    n_obs - the number of cells the arrays actually describe - is derived from the
    obs columns, not from the number_cells attribute: prep copies number_cells
    straight from the source Xenium cells.zarr, so it counts the full
    segmentation even when cells were later dropped for having no label.
    """
    cells = os.path.join(tissue_dir, "cells")
    if not os.path.isdir(cells):
        R.warn(where, "no cells/ - image-only tissue (normal for CellDIVE, a problem for Xenium)")
        return None, None, None

    attrs, err = read_json(os.path.join(cells, ".zattrs"))
    if err:
        R.error(where, f"cells/.zattrs {err}")
        return None, None, None

    n_cells_attr = attrs.get("number_cells")
    if not isinstance(n_cells_attr, int):
        R.error(where, f"cells/.zattrs number_cells={n_cells_attr!r}; the Data info tab throws "
                       "without an integer")
        n_cells_attr = None

    offset = attrs.get("polygon_offset")
    if not isinstance(offset, int) or offset <= 0:
        R.error(where, f"cells/.zattrs polygon_offset={offset!r}; must be a positive int "
                       "(floats per polygon = 2 x vertices)")
        offset = None
    elif offset % 2:
        R.error(where, f"cells/.zattrs polygon_offset={offset} is odd; it counts floats, "
                       "so it must be even")

    if attrs.get("major_version") != 6:
        R.warn(where, f"cells/.zattrs major_version={attrs.get('major_version')!r}; the app "
                      "warns on anything but 6")
    if not isinstance(attrs.get("annotation_dropdown_options"), list):
        R.warn(where, "cells/.zattrs annotation_dropdown_options is missing or not a list; "
                      "the annotation dropdown will be empty")

    # obs_groups / n_unique_obs are paired by index where they are present (prep
    # writes both; the synthetic fixture writes neither, so absence is fine).
    obs_groups = attrs.get("obs_groups")
    n_unique = attrs.get("n_unique_obs")
    if isinstance(obs_groups, list) and isinstance(n_unique, list) \
            and len(obs_groups) != len(n_unique):
        R.warn(where, f"cells/.zattrs obs_groups has {len(obs_groups)} entries but "
                      f"n_unique_obs has {len(n_unique)}; they are paired by index")

    x_genes = attrs.get("X_gene_names")
    if x_genes is not None and not isinstance(x_genes, list):
        R.error(where, "cells/.zattrs X_gene_names is not a list")
        x_genes = None

    obs_dir = os.path.join(cells, "obs")
    obs_cols, obs_lengths = [], {}
    if not os.path.isdir(obs_dir):
        R.warn(where, "no cells/obs - no cell annotations to colour by")
    else:
        for name in sorted(os.listdir(obs_dir)):
            col = os.path.join(obs_dir, name)
            if name.startswith(".") or not os.path.isdir(col):
                continue
            obs_cols.append(name)
            length, _ = obs_column_length(R, where, col, name)
            if length is not None:
                obs_lengths[name] = length

    n_obs = None
    if obs_lengths:
        tally = {}
        for length in obs_lengths.values():
            tally[length] = tally.get(length, 0) + 1
        n_obs = max(tally, key=lambda k: tally[k])
        odd = sorted(n for n, length in obs_lengths.items() if length != n_obs)
        if odd:
            R.error(where, f"{len(odd)} obs column(s) disagree with the other "
                           f"{tally[n_obs]} on cell count ({n_obs}): "
                           f"{[(n, obs_lengths[n]) for n in odd[:EXAMPLES]]}")

    verts = os.path.join(cells, "uns", "polygon_vertices")
    if not os.path.isdir(verts):
        R.error(where, "cells/uns/polygon_vertices missing; cells cannot be drawn")
    else:
        meta = check_array(R, where, verts, ndim=1, dtypes=FLOAT32,
                           label="cells/uns/polygon_vertices")
        shape = (meta or {}).get("shape") or []
        if meta and len(shape) == 1 and offset:
            total = shape[0]
            if total % offset:
                R.error(where, f"cells/uns/polygon_vertices length {total} is not a multiple "
                               f"of polygon_offset {offset}")
            elif n_obs is not None and total // offset != n_obs:
                R.error(where, f"cells/uns/polygon_vertices holds {total // offset} polygons "
                               f"but obs describes {n_obs} cells; polygons and annotations "
                               "will not line up")

    x_dir = os.path.join(cells, "X")
    if os.path.isdir(x_dir):
        x_attrs, _ = read_json(os.path.join(x_dir, ".zattrs"))
        encoding = (x_attrs or {}).get("encoding-type")
        if os.path.exists(os.path.join(x_dir, ".zarray")):
            meta = check_array(R, where, x_dir, ndim=2, dtypes=FLOAT32, label="cells/X")
            if meta and len(meta.get("shape", [])) == 2:
                rows, cols = meta["shape"]
                if n_obs is not None and rows != n_obs:
                    R.error(where, f"cells/X has {rows} rows but obs describes {n_obs} cells")
                if x_genes is not None and cols != len(x_genes):
                    R.error(where, f"cells/X has {cols} columns but X_gene_names has "
                                   f"{len(x_genes)} entries")
        elif encoding in ("csr_matrix", "csc_matrix"):
            level = R.error if x_genes else R.warn
            level(where, f"cells/X is a sparse {encoding} group; the app slices a dense "
                         "(n_cells, n_genes) array, so 'view as counts' cell colouring "
                         "cannot read it")
        else:
            R.error(where, "cells/X exists but is neither a dense array nor a sparse "
                           "anndata group")
    elif x_genes:
        R.warn(where, "cells/.zattrs lists X_gene_names but there is no cells/X matrix; "
                      "gene-expression cell colouring will be unavailable")

    dropdown = [c for c in (attrs.get("annotation_dropdown_options") or [])
                if isinstance(c, str) and c != "None"]
    absent = [c for c in dropdown if c not in obs_cols]
    if absent:
        R.warn(where, f"annotation_dropdown_options lists {len(absent)} column(s) with no "
                      f"obs array: {absent[:EXAMPLES]}")

    if n_cells_attr is not None and n_obs is not None:
        if n_cells_attr < n_obs:
            R.error(where, f"cells/.zattrs number_cells={n_cells_attr} is smaller than the "
                           f"{n_obs} cells in obs; the app allocates the 'All cells' code "
                           "array from number_cells, so cells would be dropped")
        elif n_cells_attr > n_obs:
            R.warn(where, f"cells/.zattrs number_cells={n_cells_attr} but obs describes "
                          f"{n_obs} cells - expected when cells were dropped for having no "
                          "label (prep copies number_cells from the source cells.zarr); the "
                          "Data info tab will report the larger number")

    return obs_cols, n_obs, n_cells_attr


# ---------------------------------------------------------------- transcripts

def check_transcripts(R, where, tissue_dir):
    tdir = os.path.join(tissue_dir, "transcripts")
    if not os.path.isdir(tdir):
        R.warn(where, "no transcripts/ - the transcript layer will be unavailable")
        return

    attrs, err = read_json(os.path.join(tdir, ".zattrs"))
    if err:
        R.error(where, f"transcripts/.zattrs {err}")
        return
    for key in ("number_genes", "number_rnas"):
        if not isinstance(attrs.get(key), int):
            R.error(where, f"transcripts/.zattrs {key}={attrs.get(key)!r}; the Data info tab "
                           "requires an integer")

    pos_attrs, perr = read_json(os.path.join(tdir, "positions", ".zattrs"))
    if perr:
        R.error(where, f"transcripts/positions/.zattrs {perr}; it is fetched as a literal URL "
                       "and must exist")
        return
    genes = pos_attrs.get("gene_names")
    if not isinstance(genes, list) or not genes:
        R.error(where, "transcripts/positions/.zattrs has no gene_names list")
        return
    if isinstance(attrs.get("number_genes"), int) and attrs["number_genes"] != len(genes):
        R.warn(where, f"transcripts/.zattrs number_genes={attrs['number_genes']} but "
                      f"positions/.zattrs lists {len(genes)} gene_names")

    missing_pos, bad_pos, missing_q, mismatched = [], [], [], []
    for i in range(len(genes)):
        pmeta, pos_err = zarray(os.path.join(tdir, "positions", str(i)))
        if pos_err:
            missing_pos.append(i)
            continue
        pshape = pmeta.get("shape", [])
        if len(pshape) != 2 or pshape[1] != 2:
            bad_pos.append((i, pshape))
        qmeta, qerr = zarray(os.path.join(tdir, "q_scores", str(i)))
        if qerr:
            missing_q.append(i)
        elif len(qmeta.get("shape", [])) == 1 and pshape and qmeta["shape"][0] != pshape[0]:
            mismatched.append((i, pshape[0], qmeta["shape"][0]))

    if missing_pos:
        R.error(where, f"{len(missing_pos)} gene(s) in gene_names have no positions array "
                       f"(indices {missing_pos[:EXAMPLES]}); the gene index IS the dataset name")
    if bad_pos:
        R.error(where, f"{len(bad_pos)} positions array(s) are not 2-D (N, 2) - a flat 1-D "
                       f"array breaks the transcript worker: {bad_pos[:EXAMPLES]}")
    if missing_q:
        R.error(where, f"{len(missing_q)} gene(s) have positions but no q_scores "
                       f"(indices {missing_q[:EXAMPLES]})")
    if mismatched:
        R.error(where, f"{len(mismatched)} gene(s) have q_scores of a different length than "
                       f"positions (index, n_pos, n_q): {mismatched[:EXAMPLES]}")

    density = os.path.join(tdir, "density", "gene")
    if not os.path.isdir(density):
        R.warn(where, "no transcripts/density/gene - the blended heatmap ('Paired') mode "
                      "will be unavailable")
        return
    dattrs, derr = read_json(os.path.join(density, ".zattrs"))
    if derr:
        R.error(where, f"transcripts/density/gene/.zattrs {derr}; it is fetched as a literal URL")
        return
    for key in ("rows", "cols", "gene_names", "origin"):
        if key not in dattrs:
            R.error(where, f"transcripts/density/gene/.zattrs missing {key}")
    rows = dattrs.get("rows")
    dgenes = dattrs.get("gene_names")
    indptr = check_array(R, where, os.path.join(density, "indptr"), ndim=1,
                         label="transcripts/density/gene/indptr")
    if indptr and isinstance(rows, int) and isinstance(dgenes, list):
        expected = len(dgenes) * rows + 1
        if indptr.get("shape", [None])[0] != expected:
            R.error(where, f"density indptr length {indptr.get('shape')}, expected "
                           f"{expected} (n_genes * rows + 1, genes stacked vertically)")
    for name in ("indices", "data"):
        check_array(R, where, os.path.join(density, name), ndim=1,
                    label=f"transcripts/density/gene/{name}")


# ------------------------------------------------------------------- manifest

def _is_rgb(v):
    return (isinstance(v, list) and len(v) == 3
            and all(isinstance(c, int) and 0 <= c <= 255 for c in v))


def check_manifest_entry(R, where, entry, obs_cols, channel_labels):
    if not isinstance(entry, dict):
        R.error(where, "manifest entry is not an object")
        return

    if "nCells" in entry and not isinstance(entry["nCells"], str):
        R.warn(where, f"nCells is {type(entry['nCells']).__name__}, not a string "
                      "(prep writes strings like '131k')")

    fm = entry.get("filterableMetadata")
    if fm is not None:
        if not isinstance(fm, dict):
            R.error(where, "filterableMetadata is not an object")
        else:
            for k, v in fm.items():
                if not (isinstance(v, str)
                        or (isinstance(v, list) and all(isinstance(x, str) for x in v))):
                    R.error(where, f"filterableMetadata['{k}'] must be a string or list of "
                                   f"strings, got {type(v).__name__}")

    si = entry.get("sampleInfo")
    if si is not None:
        if not isinstance(si, list):
            R.error(where, "sampleInfo is not a list")
        else:
            for i, row in enumerate(si):
                if not isinstance(row, dict) or not row.get("label"):
                    R.warn(where, f"sampleInfo[{i}] has no label and will be skipped")

    chans = entry.get("channels")
    if chans is not None:
        if not isinstance(chans, list):
            R.error(where, "channels is not a list")
        else:
            for i, ch in enumerate(chans):
                if not isinstance(ch, dict):
                    R.error(where, f"channels[{i}] is not an object")
                    continue
                win = ch.get("window") or {}
                missing = [k for k in ("min", "max", "start", "end") if k not in win]
                if missing:
                    R.error(where, f"channels[{i}] window missing {missing}")
                if channel_labels and ch.get("label") not in channel_labels:
                    R.warn(where, f"channels[{i}] label {ch.get('label')!r} matches no omero "
                                  "channel label; contrast overrides are matched by label and "
                                  "will be ignored")

    keep = entry.get("obsColumnsToKeep")
    if keep is not None:
        if not isinstance(keep, list):
            R.error(where, "obsColumnsToKeep is not a list")
        elif obs_cols:
            absent = [c for c in keep if c not in obs_cols]
            if absent:
                R.warn(where, f"obsColumnsToKeep names {len(absent)} column(s) not in "
                              f"cells/obs: {absent[:EXAMPLES]}")

    cc = entry.get("customColors")
    if cc is None:
        return
    if not isinstance(cc, dict):
        R.error(where, "customColors is not an object")
        return
    for col, spec in cc.items():
        if not isinstance(spec, dict):
            R.error(where, f"customColors['{col}'] is not an object")
            continue
        if obs_cols and col not in obs_cols:
            R.warn(where, f"customColors['{col}'] is not a cells/obs column; it will never apply")
        if not isinstance(spec.get("continuous"), bool):
            R.warn(where, f"customColors['{col}'] has no boolean 'continuous' flag")
        colors = spec.get("colors")
        if colors is None:
            continue
        if spec.get("continuous"):
            if not isinstance(colors, list) or len(colors) < 2:
                R.warn(where, f"customColors['{col}'] is continuous but has fewer than 2 "
                              "stops; it falls back to viridis")
            else:
                bad = next((s for s in colors if not _is_rgb(s)), None)
                if bad is not None:
                    R.error(where, f"customColors['{col}'] stop {bad!r} is not an [R, G, B] "
                                   "triple of ints 0-255")
        elif not isinstance(colors, dict):
            R.error(where, f"customColors['{col}'] is categorical, so colors must be "
                           "{category: [R, G, B]}")
        else:
            bad = next(((c, v) for c, v in colors.items() if not _is_rgb(v)), None)
            if bad is not None:
                R.error(where, f"customColors['{col}']['{bad[0]}'] = {bad[1]!r} is not an "
                               "[R, G, B] triple of ints 0-255")


# ----------------------------------------------------------------------- main

def validate(root):
    R = Report()
    if not os.path.isdir(root):
        R.error(root, "not a directory")
        return R, {}

    manifest, merr = read_json(os.path.join(root, "tissue-set-manifest.json"))
    if merr:
        R.error("tissue-set-manifest.json", f"{merr}; without it the app shows no tissues")
        manifest = {}
    elif not isinstance(manifest, dict):
        R.error("tissue-set-manifest.json", "must be a JSON object keyed by dataset uuid, "
                                            f"got {type(manifest).__name__}")
        manifest = {}
    elif not manifest:
        R.error("tissue-set-manifest.json", "is empty; no tissues will be shown")

    entries = os.listdir(root)
    dirs = sorted(d for d in entries
                  if d.endswith(SUFFIX) and os.path.isdir(os.path.join(root, d)))
    dir_keys = {d[: -len(SUFFIX)]: d for d in dirs}

    for key in manifest:
        if key not in dir_keys:
            R.error(f"manifest[{key}]", f"no {key}{SUFFIX} directory; the card renders but "
                                        "fails to load")
    for key, dname in dir_keys.items():
        if key not in manifest:
            R.error(dname, "not in tissue-set-manifest.json; this tissue is invisible in the app")

    if not dir_keys:
        R.error(root, f"no *{SUFFIX} directories here; is this the *_app_ready directory "
                      "rather than the -o base it sits next to?")

    junk = sorted(d for d in entries if d.startswith("."))
    if junk and dir_keys:
        R.warn(os.path.basename(root) or root,
               f"dotfiles present ({junk[:EXAMPLES]}); exclude them before uploading")

    per_tissue = {}
    for key in sorted(dir_keys):
        tissue_dir = os.path.join(root, dir_keys[key])
        check_v3_stores(R, key, tissue_dir)
        channel_labels = check_image(R, key, tissue_dir)
        obs_cols, n_obs, n_cells_attr = check_cells(R, key, tissue_dir)
        check_transcripts(R, key, tissue_dir)

        panel, gerr = read_json(os.path.join(tissue_dir, "gene_panel.json"))
        if gerr:
            R.warn(key, f"gene_panel.json {gerr}; the Data info tab fetches it with no catch")
        else:
            payload = (panel or {}).get("payload") or {}
            pnl = payload.get("panel") or {}
            for k in ("species", "tissue", "num_gene_targets"):
                if k not in pnl:
                    R.warn(key, f"gene_panel.json payload.panel missing {k}")
            if "version" not in (payload.get("chemistry") or {}):
                R.warn(key, "gene_panel.json payload.chemistry missing version")

        if not os.path.exists(os.path.join(tissue_dir, "thumbnail.png")):
            R.warn(key, "no thumbnail.png; the landing-page card falls back to a placeholder")

        if key in manifest:
            check_manifest_entry(R, key, manifest[key], obs_cols, channel_labels)

        per_tissue[key] = {
            "directory": dir_keys[key],
            "in_manifest": key in manifest,
            "channels": len(channel_labels) if channel_labels else 0,
            "cells": n_obs,
            "number_cells_attr": n_cells_attr,
            "obs_columns": len(obs_cols) if obs_cols else 0,
            "has_transcripts": os.path.isdir(os.path.join(tissue_dir, "transcripts")),
        }

    return R, per_tissue


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("directory",
                    help="path to a *_app_ready directory (holds tissue-set-manifest.json)")
    ap.add_argument("--json", action="store_true", help="machine-readable output")
    ap.add_argument("--quiet", action="store_true", help="only print problems and the verdict")
    args = ap.parse_args()

    root = os.path.abspath(args.directory)
    R, per_tissue = validate(root)

    if args.json:
        print(json.dumps({
            "directory": root,
            "tissues": per_tissue,
            "errors": R.errors,
            "warnings": R.warnings,
            "ok": not R.errors,
        }, indent=2))
        return 1 if R.errors else 0

    print(root)
    if not args.quiet:
        print(f"\n{len(per_tissue)} tissue(s)")
        for key, t in per_tissue.items():
            cells = "no cells" if t["cells"] is None else f"{t['cells']} cells"
            if t["cells"] is not None and t["number_cells_attr"] not in (None, t["cells"]):
                cells += f" (number_cells attr {t['number_cells_attr']})"
            print(f"  {key:<40} {t['channels']} channel(s), {cells}, "
                  f"{t['obs_columns']} obs column(s), "
                  f"transcripts: {'yes' if t['has_transcripts'] else 'no'}")

    if R.errors:
        print(f"\nERRORS ({len(R.errors)}) - these break the app:")
        for e in R.errors:
            print(f"  {e}")
    if R.warnings:
        print(f"\nWARNINGS ({len(R.warnings)}):")
        for w in R.warnings:
            print(f"  {w}")

    if R.errors:
        print(f"\nFAIL: {len(R.errors)} error(s), {len(R.warnings)} warning(s). "
              "Do not upload or serve this directory until they are fixed.")
        return 1
    print(f"\nOK: 0 errors, {len(R.warnings)} warning(s). Safe to serve or upload.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
