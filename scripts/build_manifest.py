#!/usr/bin/env python3
"""Build the per-tissue processing manifest for the LN_Aging Xenium prep pipeline.

Joins four sources of truth:
  1. adata_06112026.h5ad  obs['sample'] categories  (the 41 tissues to process)
  2. batch-ledger.csv                               (tissue ID -> xenium tar on GCS FUSE)
  3. ome_tif/                                       (post-Xenium imaging rounds, T1..T4)
  4. alignment_matix/                               (Xenium Explorer affine per round)

Resolution rules (defaults agreed 2026-08-11):
  * duplicate ledger tars per tissue      -> newest AIFI-<timestamp> upload wins
  * duplicate tif variants (.ome-00N.tif) -> same size: prefer plain .ome.tif;
                                             different size: largest wins, WARN
  * *_ch0003_alphasma_vimentin.ome.tif    -> skipped (re-upload of the morphology
                                             channel already inside every tar)
  * _double/_three/_Aligned_CF/_BF files  -> ignored (only plain T<n> rounds used)
  * TIS10745-001-001 T1 upper+lower       -> both matrices attached to the T1 round
                                             (two-piece alignment, composited at merge)
  * a round without a matrix (or matrix without a tif) -> round excluded, WARN

Outputs processing_manifest.json and prints a validation report.

Usage: python build_manifest.py [DATA_ROOT]
DATA_ROOT is the directory holding adata_06112026.h5ad, batch-ledger.csv,
ome_tif/ and alignment_matix/ (default: current directory); the manifest is
written there too.
"""

import json
import os
import re
import sys
from collections import defaultdict

import h5py
import pandas as pd

ROOT = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.getcwd()
ADATA = os.path.join(ROOT, "adata_06112026.h5ad")
LEDGER = os.path.join(ROOT, "batch-ledger.csv")
OME_DIR = os.path.join(ROOT, "ome_tif")
MTX_DIR = os.path.join(ROOT, "alignment_matix")
GCS_BASE = "/home/workspace/input/2141979726/LN_Aging"
OUT = os.path.join(ROOT, "processing_manifest.json")

warnings = []


def warn(msg):
    warnings.append(msg)
    print(f"  WARN: {msg}")


def adata_samples():
    with h5py.File(ADATA, "r") as f:
        return sorted(c.decode() for c in f["obs/sample/categories"][:])


def resolve_tars(samples):
    """tissue -> (tar_path, file_id); newest AIFI upload wins on duplicates."""
    df = pd.read_csv(LEDGER)
    ledger_ids = set(df["file.batchID"])
    missing = set(samples) - ledger_ids
    extra = ledger_ids - set(samples)
    if missing:
        warn(f"samples missing from ledger: {sorted(missing)}")
    if extra:
        warn(f"ledger tissues not in adata (ignored): {sorted(extra)}")

    tars = {}
    for tis, grp in df.groupby("file.batchID"):
        if tis not in samples:
            continue
        # file.name = 'AIFI-<iso timestamp>Z/output-...tar[.gz]'; ISO sorts lexically
        grp = grp.copy()
        grp["ts"] = grp["file.name"].str.extract(r"AIFI-([^/]+)Z/")[0]
        grp = grp.sort_values("ts")
        if len(grp) > 1:
            dropped = grp.iloc[:-1]["file.name"].tolist()
            warn(f"{tis}: {len(grp)} tar uploads, keeping newest "
                 f"({grp.iloc[-1]['ts']}); dropping {len(dropped)} older")
        row = grp.iloc[-1]
        path = os.path.join(GCS_BASE, row["file.id"], row["file.name"])
        if not os.path.exists(path):
            warn(f"{tis}: tar not found on GCS FUSE: {path}")
            continue
        tars[tis] = {
            "tar_path": path,
            "tar_bytes": os.path.getsize(path),
            "hise_file_id": row["file.id"],
        }
    return tars


# ---------------------------------------------------------------- post-Xenium

TIF_RE = re.compile(
    r"^(TIS[\d-]+)_T(\d+)(?P<variant>_double|_three|_BF|_Aligned_CF)?"
    r"\.ome(?P<copy>-\d+)?\.tif$"
)
CH_RE = re.compile(r"^(TIS[\d-]+)_ch\d{4}_.*\.ome\.tif$")


def inventory_tifs():
    """(tis, 'T<n>') -> chosen tif path; variants and ch000x files skipped."""
    candidates = defaultdict(list)  # (tis, round) -> [(path, is_plain_copy)]
    for f in sorted(os.listdir(OME_DIR)):
        full = os.path.join(OME_DIR, f)
        if not os.path.isfile(full) or not f.endswith(".tif"):
            continue
        if CH_RE.match(f):
            continue  # morphology-channel re-upload, already in the tar
        m = TIF_RE.match(f)
        if not m:
            warn(f"unrecognized tif name, skipped: {f}")
            continue
        if m.group("variant"):
            warn(f"variant tif ignored: {f}")
            continue
        tis, rnd = m.group(1), f"T{m.group(2)}"
        candidates[(tis, rnd)].append((full, m.group("copy") is None))

    chosen = {}
    for key, opts in candidates.items():
        if len(opts) == 1:
            chosen[key] = opts[0][0]
            continue
        sizes = {p: os.path.getsize(p) for p, _ in opts}
        if len(set(sizes.values())) == 1:
            # identical re-downloads: prefer the plain .ome.tif name
            plain = [p for p, is_plain in opts if is_plain]
            chosen[key] = plain[0] if plain else sorted(sizes)[0]
        else:
            pick = max(sizes, key=sizes.get)
            warn(f"{key[0]} {key[1]}: duplicate tifs with DIFFERENT sizes "
                 f"{ {os.path.basename(p): s for p, s in sizes.items()} }; "
                 f"keeping largest {os.path.basename(pick)}")
            chosen[key] = pick
    return chosen


def inventory_matrices():
    """(tis, 'T<n>') -> [matrix.csv paths] (>1 only for upper/lower splits)."""
    out = defaultdict(list)
    for f in sorted(os.listdir(MTX_DIR)):
        full = os.path.join(MTX_DIR, f)
        m = re.match(r"^(TIS[\d-]+)_T(\d+)_alignment_files_\d+$", f)
        if m and os.path.isdir(full):
            mtx = os.path.join(full, "matrix.csv")
            if os.path.isfile(mtx):
                out[(m.group(1), f"T{m.group(2)}")].append(mtx)
            else:
                warn(f"alignment dir without matrix.csv: {f}")
            continue
        m = re.match(r"^(TIS[\d-]+)_T(\d+)(?:_(upper|lower))?_matrix\.csv$", f)
        if m and os.path.isfile(full):
            out[(m.group(1), f"T{m.group(2)}")].append(full)
            continue
        if os.path.isfile(full) or os.path.isdir(full):
            warn(f"unrecognized alignment entry, skipped: {f}")
    return out


def validate_matrix(path):
    """3x3 affine, last row [0,0,1], scale ~ 0.1625/0.2125 = 0.7647."""
    import numpy as np
    M = np.loadtxt(path, delimiter=",")
    if M.shape != (3, 3) or not np.allclose(M[2], [0, 0, 1]):
        return f"bad shape/last row in {path}"
    scale = np.sqrt(abs(np.linalg.det(M[:2, :2])))
    if not (0.5 < scale < 1.2):
        return f"suspicious scale {scale:.4f} in {path}"
    return None


def main():
    samples = adata_samples()
    print(f"adata samples: {len(samples)}")

    tars = resolve_tars(samples)
    print(f"tars resolved: {len(tars)}/{len(samples)}")

    tifs = inventory_tifs()
    mtxs = inventory_matrices()

    tif_keys, mtx_keys = set(tifs), set(mtxs)
    for tis, rnd in sorted(tif_keys - mtx_keys):
        warn(f"{tis} {rnd}: tif has NO alignment matrix -> round excluded")
    for tis, rnd in sorted(mtx_keys - tif_keys):
        warn(f"{tis} {rnd}: matrix has no tif -> ignored")

    manifest = {}
    for tis in samples:
        if tis not in tars:
            warn(f"{tis}: NO TAR, tissue cannot be processed")
            continue
        rounds = []
        for (t, rnd) in sorted(k for k in tif_keys & mtx_keys if k[0] == tis):
            for mtx in mtxs[(t, rnd)]:
                err = validate_matrix(mtx)
                if err:
                    warn(err)
            rounds.append({
                "name": rnd,
                "tif": tifs[(t, rnd)],
                "matrices": sorted(mtxs[(t, rnd)]),
            })
        manifest[tis] = {**tars[tis], "rounds": rounds}

    with open(OUT, "w") as f:
        json.dump({"tissues": manifest, "warnings": warnings}, f, indent=2)

    n_post = sum(1 for v in manifest.values() if v["rounds"])
    n_rounds = sum(len(v["rounds"]) for v in manifest.values())
    total_tb = sum(v["tar_bytes"] for v in manifest.values()) / 2**40
    print(f"\n=== {OUT} ===")
    print(f"tissues: {len(manifest)}  with post-Xenium: {n_post}  "
          f"total rounds: {n_rounds}  total tar size: {total_tb:.2f} TiB")
    for tis, v in manifest.items():
        rd = ", ".join(
            r["name"] + ("(x%d mtx)" % len(r["matrices"]) if len(r["matrices"]) > 1 else "")
            for r in v["rounds"]) or "-"
        print(f"  {tis:24s} {v['tar_bytes']/2**30:5.1f}G  rounds: {rd}")
    print(f"\n{len(warnings)} warnings")
    return 0 if len(manifest) == len(samples) else 1


if __name__ == "__main__":
    sys.exit(main())
