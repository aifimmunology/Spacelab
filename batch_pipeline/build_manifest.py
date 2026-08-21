#!/usr/bin/env python3
"""Build the per-tissue processing manifest for the data prep pipeline.

Outputs processing_manifest.json and prints a validation report.

Post-Xenium imaging (--additional-imaging / --alignment-matrix) is optional:
tissues without additional post-Xenium imaging to align are emitted with no
rounds.
"""

import argparse
import json
import os
import re
from collections import defaultdict

import h5py
import pandas as pd
import tifffile

warnings = []

DEFAULT_TIF_RE = (
    r"^(TIS[\d-]+)_T(\d+)(?P<variant>_double|_three|_BF|_Aligned_CF)?"
    r"\.ome(?P<copy>-\d+)?\.tif$"
)
DEFAULT_CH_RE = r"^(TIS[\d-]+)_ch\d{4}_.*\.ome\.tif$"

# Xenium morphology-image pixel size (um/px) is an instrument constant; the
# post-Xenium round pixel size is read from each round's OME-TIFF, so the only
# assumption left in the scale check is this reference value (overridable).
DEFAULT_XENIUM_PX_UM = 0.2125
DEFAULT_SCALE_TOL = 0.05


def parse_args():
    p = argparse.ArgumentParser(description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--anndata", required=True,
                   help="assembled multi-tissue anndata (.h5ad) to process")
    p.add_argument("--ledger", required=True,
                   help="""batch ledger CSV (tissue ID -> xenium tar on GCS FUSE)
                           Genearte with: 
                            hp.get_file_descriptors(
                                query_dict={'fileType': ['xenium-ranger-output'], 'batchID':batchIDs}
                            )
                            """)
    p.add_argument("--gcs-base", required=True,
                   help="(/home/workspace/input/XXXXXXXX/PROJECT)base path on the GCS FUSE mount holding the xenium tars")
    p.add_argument("--additional-imaging", default=None,
                   help="directory of post-Xenium OME-TIFF imaging rounds "
                        "(optional; omit for tissues with no post-Xenium imaging)")
    p.add_argument("--alignment-matrix", default=None,
                   help="directory of Xenium Explorer affine alignment matrices "
                        "(optional; omit for tissues with no post-Xenium imaging)")
    p.add_argument("--output", default="processing_manifest.json",
                   help="output manifest path (default: processing_manifest.json)")
    p.add_argument("--tif-regex", default=DEFAULT_TIF_RE,
                   help="regex matching post-Xenium round OME-TIFF filenames; must "
                        "capture the tissue ID (group 1) and round number (group 2), "
                        "and expose named groups 'variant' and 'copy' "
                        f"(default: {DEFAULT_TIF_RE!r})")
    p.add_argument("--ch-regex", default=DEFAULT_CH_RE,
                   help="regex matching morphology-channel re-uploads to skip "
                        f"(default: {DEFAULT_CH_RE!r})")
    p.add_argument("--xenium-pixel-um", type=float, default=DEFAULT_XENIUM_PX_UM,
                   help="Xenium morphology-image pixel size in um/px, used as the "
                        "denominator of the expected alignment-matrix scale "
                        f"(default: {DEFAULT_XENIUM_PX_UM}); the numerator "
                        "(post-Xenium pixel size) is read from each round's OME-TIFF")
    p.add_argument("--matrix-scale-tol", type=float, default=DEFAULT_SCALE_TOL,
                   help="allowed relative deviation of the matrix scale from the "
                        f"expected pixel-size ratio (default: {DEFAULT_SCALE_TOL} = "
                        f"{DEFAULT_SCALE_TOL*100:.0f}%%)")
    return p.parse_args()


def warn(msg):
    warnings.append(msg)
    print(f"  WARN: {msg}")


def adata_samples(adata_path):
    with h5py.File(adata_path, "r") as f:
        return sorted(c.decode() for c in f["obs/sample/categories"][:])


def resolve_tars(samples, ledger_path, gcs_base):
    """tissue -> (tar_path, file_id); newest AIFI upload wins on duplicates."""
    df = pd.read_csv(ledger_path)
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
        path = os.path.join(gcs_base, row["file.id"], row["file.name"])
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


def inventory_tifs(ome_dir, tif_re=DEFAULT_TIF_RE, ch_re=DEFAULT_CH_RE):
    """(tis, 'T<n>') -> chosen tif path; variants and ch000x files skipped."""
    if not ome_dir:
        return {}
    tif_re = re.compile(tif_re)
    ch_re = re.compile(ch_re)
    candidates = defaultdict(list)  # (tis, round) -> [(path, is_plain_copy)]
    for f in sorted(os.listdir(ome_dir)):
        full = os.path.join(ome_dir, f)
        if not os.path.isfile(full) or not f.endswith(".tif"):
            continue
        if ch_re.match(f):
            continue  # morphology-channel re-upload, already in the tar
        m = tif_re.match(f)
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


def inventory_matrices(mtx_dir):
    """(tis, 'T<n>') -> [matrix.csv paths] (>1 only for upper/lower splits)."""
    out = defaultdict(list)
    if not mtx_dir:
        return out
    for f in sorted(os.listdir(mtx_dir)):
        full = os.path.join(mtx_dir, f)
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


def tif_pixel_um(path):
    """PhysicalSizeX (um/px) from a TIFF's OME-XML header, or None if absent."""
    with tifffile.TiffFile(path, is_ome=False) as t:
        xml = t.pages[0].description or ""
    m = re.search(r'PhysicalSizeX="([\d.eE+-]+)"', xml)
    return float(m.group(1)) if m else None


def validate_matrix(path, tif_path, xenium_px_um, scale_tol):
    """Sanity-check a 3x3 affine CSV against the data. Returns a list of warning
    strings (empty == OK).

    The affine's linear scale should equal the pixel-size ratio between the
    post-Xenium round image (read from `tif_path`'s PhysicalSizeX) and the
    Xenium morphology image (`xenium_px_um`, an instrument constant). Nothing
    about the scale is hard-coded; if the round's PhysicalSizeX is missing the
    scale check is skipped with a warning rather than guessed.
    """
    import numpy as np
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


def main():
    args = parse_args()

    samples = adata_samples(args.anndata)
    print(f"adata samples: {len(samples)}")

    tars = resolve_tars(samples, args.ledger, args.gcs_base)
    print(f"tars resolved: {len(tars)}/{len(samples)}")

    tifs = inventory_tifs(args.additional_imaging, args.tif_regex, args.ch_regex)
    mtxs = inventory_matrices(args.alignment_matrix)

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
            tif_path = tifs[(t, rnd)]
            for mtx in mtxs[(t, rnd)]:
                for msg in validate_matrix(mtx, tif_path,
                                           args.xenium_pixel_um,
                                           args.matrix_scale_tol):
                    warn(msg)
            rounds.append({
                "name": rnd,
                "tif": tifs[(t, rnd)],
                "matrices": sorted(mtxs[(t, rnd)]),
            })
        manifest[tis] = {**tars[tis], "rounds": rounds}

    with open(args.output, "w") as f:
        json.dump({"tissues": manifest, "warnings": warnings}, f, indent=2)

    n_post = sum(1 for v in manifest.values() if v["rounds"])
    n_rounds = sum(len(v["rounds"]) for v in manifest.values())
    total_tb = sum(v["tar_bytes"] for v in manifest.values()) / 2**40
    print(f"\n=== {args.output} ===")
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
    raise SystemExit(main())
