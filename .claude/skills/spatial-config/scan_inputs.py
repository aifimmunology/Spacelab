#!/usr/bin/env python3
"""Inventory a directory tree for spatial-data-explorer conversion inputs.

Reports what is there and pairs NOTHING. Every candidate is identified by a
format fact -- experiment.xenium as a filename, a .csv whose contents are a 3x3
affine, a .h5ad's own obs/sample categories -- never by guessing what a filename
means. The pairing of image to tissue, and matrix to image, is the user's call.

  python scan_inputs.py <dir> [--json]
"""

import argparse
import csv
import json
import os
import sys

XENIUM_MARKER = "experiment.xenium"
CLASSIC = ("transcripts.parquet", "cell_feature_matrix.h5")
ZARR_ZIP = ("cells.zarr.zip", "cell_feature_matrix.zarr.zip", "transcripts.zarr.zip")
SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv"}


def walk(root):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames
                       if d not in SKIP_DIRS and not d.endswith(".zarr")]
        yield dirpath, dirnames, filenames


def find_runs(root):
    """A Xenium run is any directory holding experiment.xenium."""
    runs = []
    for dirpath, _, filenames in walk(root):
        if XENIUM_MARKER not in filenames:
            continue
        spec = {}
        try:
            with open(os.path.join(dirpath, XENIUM_MARKER)) as f:
                spec = json.load(f)
        except (OSError, ValueError) as e:
            spec = {"_unreadable": str(e)}
        morph = os.path.join(dirpath, "morphology_focus")
        channels = sorted(f for f in os.listdir(morph)
                          if f.endswith(".ome.tif")) if os.path.isdir(morph) else []
        runs.append({
            "xenium_dir": dirpath,
            "dir_name": os.path.basename(dirpath.rstrip("/")),
            "region_name": spec.get("region_name"),
            "panel_name": spec.get("panel_name"),
            "software": spec.get("analysis_sw_version"),
            "pixel_size": spec.get("pixel_size"),
            "layout": ("classic"
                       if all(os.path.exists(os.path.join(dirpath, f)) for f in CLASSIC)
                       else "zarr.zip"
                       if all(os.path.exists(os.path.join(dirpath, f)) for f in ZARR_ZIP)
                       else "incomplete"),
            "has_transcripts": os.path.exists(
                os.path.join(dirpath, "transcripts.parquet")),
            "morphology_channels": channels,
            "is_symlink_shim": os.path.islink(os.path.join(dirpath, "morphology_focus")),
        })
    return runs


def looks_like_affine(path):
    """True when a CSV's contents are a 3x3 matrix whose last row is 0,0,1 --
    the Xenium Explorer alignment format. This is a content check on purpose:
    the filename is not evidence of anything."""
    try:
        with open(path, newline="") as f:
            rows = [r for r in csv.reader(f) if any(c.strip() for c in r)]
        if len(rows) != 3 or any(len(r) != 3 for r in rows):
            return False
        m = [[float(c) for c in r] for r in rows]
    except (OSError, ValueError, UnicodeDecodeError):
        return False
    last = m[2]
    return abs(last[0]) < 1e-9 and abs(last[1]) < 1e-9 and abs(last[2] - 1) < 1e-9


def find_images_and_matrices(root, run_dirs):
    """OME-TIFFs and affine CSVs that sit OUTSIDE any run directory."""
    def inside_run(p):
        return any(os.path.abspath(p).startswith(os.path.abspath(r) + os.sep)
                   for r in run_dirs)

    images, matrices = [], []
    for dirpath, _, filenames in walk(root):
        for fn in sorted(filenames):
            full = os.path.join(dirpath, fn)
            if inside_run(full):
                continue
            if fn.endswith((".ome.tif", ".ome.tiff")):
                images.append({"path": full,
                               "mb": round(os.path.getsize(full) / 2**20, 1)})
            elif fn.lower().endswith(".csv") and looks_like_affine(full):
                matrices.append({"path": full})
    return images, matrices


def h5ad_samples(path):
    """The 'sample' obs categories -- the authoritative tissue_id list, since
    prep splits a combined AnnData by exactly that column."""
    try:
        import h5py
    except ImportError:
        return {"error": "h5py not installed; cannot read obs/sample"}
    try:
        with h5py.File(path, "r") as f:
            for key in ("obs/sample/categories", "obs/__categories/sample"):
                if key in f:
                    return {"samples": sorted(
                        c.decode() if isinstance(c, bytes) else str(c)
                        for c in f[key][:])}
            if "obs/sample" in f:
                return {"error": "obs/sample is not categorical; read it manually"}
            cols = list(f["obs"].keys()) if "obs" in f else []
            return {"error": "no 'sample' obs column", "obs_columns": cols}
    except (OSError, KeyError) as e:
        return {"error": str(e)}


def find_h5ads(root, run_dirs):
    out = []
    for dirpath, _, filenames in walk(root):
        for fn in sorted(filenames):
            if not fn.endswith(".h5ad"):
                continue
            full = os.path.join(dirpath, fn)
            out.append({"path": full,
                        "mb": round(os.path.getsize(full) / 2**20, 1),
                        **h5ad_samples(full)})
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("root")
    ap.add_argument("--json", action="store_true", help="machine-readable output")
    a = ap.parse_args()
    root = os.path.abspath(os.path.expanduser(a.root))
    if not os.path.isdir(root):
        sys.exit(f"not a directory: {root}")

    runs = find_runs(root)
    run_dirs = [r["xenium_dir"] for r in runs]
    images, matrices = find_images_and_matrices(root, run_dirs)
    h5ads = find_h5ads(root, run_dirs)
    report = {"root": root, "runs": runs, "images": images,
              "matrices": matrices, "h5ads": h5ads}

    if a.json:
        print(json.dumps(report, indent=2))
        return

    print(f"scanned {root}\n")
    print(f"XENIUM RUNS ({len(runs)}) -- each is one tissue")
    for r in runs:
        print(f"  {r['xenium_dir']}")
        print(f"    dir name      {r['dir_name']}")
        print(f"    region_name   {r['region_name']}   (from experiment.xenium)")
        print(f"    software      {r['software']}   layout: {r['layout']}"
              f"{'' if r['has_transcripts'] else '   NO transcripts.parquet'}")
        print(f"    morphology    {len(r['morphology_channels'])} channel file(s)"
              f"{'   [symlink shim]' if r['is_symlink_shim'] else ''}")
    if not runs:
        print("  none -- no directory here contains experiment.xenium")

    print(f"\nPOST-XENIUM IMAGES ({len(images)}) -- OME-TIFFs outside any run")
    for i in images:
        print(f"  {i['path']}  ({i['mb']} MB)")
    if not images:
        print("  none")

    print(f"\nALIGNMENT MATRICES ({len(matrices)}) -- CSVs that ARE a 3x3 affine")
    for m in matrices:
        print(f"  {m['path']}")
    if not matrices:
        print("  none -- any post-Xenium image is either pre-aligned or its "
              "matrix is elsewhere")

    print(f"\nANNDATA ({len(h5ads)})")
    for h in h5ads:
        print(f"  {h['path']}  ({h['mb']} MB)")
        if "samples" in h:
            print(f"    obs['sample'] ({len(h['samples'])}): "
                  f"{', '.join(h['samples'])}")
        else:
            print(f"    {h.get('error')}"
                  + (f"   obs columns: {h['obs_columns']}" if h.get("obs_columns") else ""))
    if not h5ads:
        print("  none")

    print("\nNothing above is paired. Image-to-tissue and matrix-to-image are "
          "yours to confirm.")


if __name__ == "__main__":
    main()
