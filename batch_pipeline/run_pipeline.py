#!/usr/bin/env python3
"""Xenium Data Prep Orchestrator.

For each tissue in processing_manifest.json (built by batch_pipeline/build_manifest.py):
  1. copy its tar from GCS FUSE to staging/ and untar (then delete the copy)
  2. if it has post-Xenium rounds, run batch_pipeline/merge_post_xenium.py -> merged OME-TIFF
  3. run data/prep_xenium_data.py for just this tissue
     (-a passes the combined AnnData; obs labels split by 'sample' inside prep)
  4. fold the run's single-tissue tissue-set-manifest.json into the accumulated
     master manifest (each prep run overwrites the file with only its tissue),
     enriching filterableMetadata with biologicalSex / ageAtCollection from
     batch-ledger.csv
  5. delete staging + merged tif, record state in pipeline_state.json

Resumable: tissues with state 'done' are skipped (--force to redo). Logs per
tissue in logs/<TIS>.log.

This is the GCS/ledger batch route. For a tissue (or a handful) already on
local disk, convert_tissue.py does the same conversion with no manifest, ledger
or h5ad, and writes the app-ready OME-Zarr in one pass instead of going through
an intermediate OME-TIFF and bioformats2raw.

All inputs/outputs (h5ad, ledger, manifest, staging/, logs/, data_app_ready/)
live under a DATA ROOT, which defaults to the current working directory and can
be overridden with --data-root. Helper scripts are resolved relative to
this file: merge_post_xenium.py lives alongside it in batch_pipeline/, and the
prep script is ../data/prep_xenium_data.py — so the pipeline can run from anywhere.

Usage
-----
  cd /path/to/data_root
  python /path/to/spatial-data-explorer/batch_pipeline/run_pipeline.py   # everything not yet done
  python run_pipeline.py --data-root /path/to/data_root   # equivalent, from anywhere
  python run_pipeline.py --tissues TIS02790-001 TIS10736-002-001
  python run_pipeline.py --dry-run
"""

import argparse
import ast
import json
import os
import shutil
import subprocess
import sys
import time
from datetime import datetime

import pandas as pd

# merge helper lives next to this file; the prep script lives in ../data/
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
PREP = os.path.join(REPO, "data", "prep_xenium_data.py")
MERGE = os.path.join(HERE, "merge_post_xenium.py")
CELL_LEVELS = ["label_L1", "label_L2", "label_L3"]
MIN_FREE_GB = 40   # refuse to start a tissue with less than this + 3x tar size

# data-root-relative paths, filled in by set_data_root() from --data-root
ROOT = MANIFEST = LEDGER = ADATA = STAGING = None
MERGED_DIR = LOG_DIR = STATE = OUT_BASE = APP_READY = None


def set_data_root(root):
    global ROOT, MANIFEST, LEDGER, ADATA, STAGING, MERGED_DIR, LOG_DIR
    global STATE, OUT_BASE, APP_READY
    ROOT = os.path.abspath(root)
    MANIFEST = os.path.join(ROOT, "processing_manifest.json")
    LEDGER = os.path.join(ROOT, "batch-ledger.csv")
    STAGING = os.path.join(ROOT, "staging")
    MERGED_DIR = os.path.join(ROOT, "merged_tifs")
    LOG_DIR = os.path.join(ROOT, "logs")
    STATE = os.path.join(ROOT, "pipeline_state.json")
    OUT_BASE = os.path.join(ROOT, "data")        # prep -o; app dir = data_app_ready
    APP_READY = OUT_BASE + "_app_ready"


def load_json(path, default):
    if os.path.exists(path):
        with open(path) as f:
            return json.load(f)
    return default


def save_json(path, obj):
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(obj, f, indent=2)
    os.replace(tmp, path)


def free_gb(path):
    st = os.statvfs(path)
    return st.f_bavail * st.f_frsize / 2**30


def run_logged(cmd, log_path, cwd=None):
    with open(log_path, "a") as lf:
        lf.write(f"\n===== {datetime.now().isoformat()} $ {' '.join(cmd)}\n")
        lf.flush()
        return subprocess.run(cmd, stdout=lf, stderr=subprocess.STDOUT, cwd=cwd)


def ledger_subject_metadata():
    """tissue -> {'biologicalSex':..., 'ageAtCollection':...} from the ledger."""
    df = pd.read_csv(LEDGER)
    out = {}
    for _, row in df.iterrows():
        tis = row["file.batchID"]
        age = None
        try:
            cd = ast.literal_eval(row["sample.customData"])
            if isinstance(cd, list) and cd:
                age = cd[0].get("data", {}).get("ageAtCollection")
        except (ValueError, SyntaxError, AttributeError):
            pass
        out[tis] = {
            "biologicalSex": str(row.get("subject.biologicalSex", "") or ""),
            "ageAtCollection": str(age) if age is not None else "",
        }
    return out


def merge_manifest(state, tis, subject_meta):
    """Fold the single-tissue manifest just written by prep into the master
    manifest kept in `state`, superseding any older zarr for the same tissue,
    then rewrite APP_READY/tissue-set-manifest.json with everything."""
    path = os.path.join(APP_READY, "tissue-set-manifest.json")
    fresh = load_json(path, {})
    master = state.setdefault("manifest", {})

    for uuid, entry in fresh.items():
        label = entry.get("majorLabel", "")
        # extra filterable metadata from the ledger
        extra = subject_meta.get(label)
        if extra:
            entry.setdefault("filterableMetadata", {}).update(
                {k: v for k, v in extra.items() if v})
        # supersede an older zarr for the same tissue label
        for old_uuid, old in list(master.items()):
            if old_uuid != uuid and old.get("majorLabel") == label:
                old_zarr = os.path.join(APP_READY, f"{old_uuid}-spatial-viz.zarr")
                print(f"  superseding old zarr for {label}: {old_uuid}")
                if os.path.isdir(old_zarr):
                    shutil.rmtree(old_zarr)
                del master[old_uuid]
        master[uuid] = entry

    save_json(path, master)
    return [u for u, e in fresh.items() if e.get("majorLabel") == tis]


def process_tissue(tis, info, state, subject_meta, args):
    t0 = time.time()
    log_path = os.path.join(LOG_DIR, f"{tis}.log")
    tar_src = info["tar_path"]
    tar_gb = info["tar_bytes"] / 2**30
    extract_dir = os.path.join(STAGING, tis)
    merged_tif = os.path.join(MERGED_DIR, f"{tis}_merged.ome.tif")

    need = MIN_FREE_GB + 2 * tar_gb
    if free_gb(ROOT) < need:
        raise RuntimeError(
            f"not enough disk: {free_gb(ROOT):.0f} GB free, want {need:.0f} GB")

    # 1. untar (streaming straight from GCS FUSE; only extracting INTO the
    # mount is disallowed, reading from it is fine and skips a 20-100 GB copy)
    if os.path.isdir(extract_dir) and os.path.exists(
            os.path.join(extract_dir, "experiment.xenium")):
        print(f"  [{tis}] staging dir already extracted, reusing")
    else:
        shutil.rmtree(extract_dir, ignore_errors=True)
        os.makedirs(extract_dir, exist_ok=True)
        print(f"  [{tis}] extracting tar ({tar_gb:.1f} GB) from GCS FUSE...")
        tar_flags = "-xzf" if tar_src.endswith(".gz") else "-xf"
        r = run_logged(
            ["tar", tar_flags, tar_src, "-C", extract_dir,
             "--strip-components=1"], log_path)
        if r.returncode:
            raise RuntimeError("untar failed")

    # 2. merge post-Xenium rounds -----------------------------------------
    rounds = info.get("rounds", [])
    if rounds and not os.path.exists(merged_tif):
        cmd = ["python3", MERGE, "--xenium-dir", extract_dir,
               "--out", merged_tif, "--tmpdir", STAGING]
        if args.merge_level:
            cmd += ["--level", str(args.merge_level)]
        for rnd in rounds:
            cmd += ["--round",
                    f"{rnd['name']}={rnd['tif']}={','.join(rnd['matrices'])}"]
            # a brightfield round ("invert": true in the manifest, or named in
            # --invert) has dark tissue on a bright slide; inverting makes it
            # composite over the fluorescence channels instead of washing them out
            if rnd.get("invert") or rnd["name"] in (args.invert or []):
                cmd += ["--invert", rnd["name"]]
        print(f"  [{tis}] merging {len(rounds)} post-Xenium round(s)...")
        r = run_logged(cmd, log_path)
        if r.returncode:
            raise RuntimeError(f"merge_post_xenium failed (see {log_path})")
    elif rounds:
        print(f"  [{tis}] merged tif already exists, reusing")

    # 3. prep --------------------------------------------------------------
    cmd = ["python3", PREP,
           "-d", extract_dir,
           "-t", tis,
           "-a", args.anndata,
           "-o", OUT_BASE,
           "--cell-levels", *CELL_LEVELS]
    if rounds:
        cmd += ["-i", merged_tif]
    print(f"  [{tis}] running prep_xenium_data.py...")
    r = run_logged(cmd, log_path, cwd=ROOT)
    if r.returncode:
        raise RuntimeError(f"prep_xenium_data failed (see {log_path})")

    # 4. manifest ------------------------------------------------------------
    new_uuids = merge_manifest(state, tis, subject_meta)
    if not new_uuids:
        raise RuntimeError("prep finished but wrote no manifest entry")
    uuid = new_uuids[0]
    zarr_dir = os.path.join(APP_READY, f"{uuid}-spatial-viz.zarr")
    if not os.path.isdir(os.path.join(zarr_dir, "cells")):
        raise RuntimeError(f"no cells store in {zarr_dir}")

    # 5. cleanup -----------------------------------------------------------
    if not args.keep_staging:
        shutil.rmtree(extract_dir, ignore_errors=True)
        shutil.rmtree(os.path.join(OUT_BASE, uuid), ignore_errors=True)
    if rounds and not args.keep_merged:
        os.remove(merged_tif)

    return {"uuid": uuid, "minutes": round((time.time() - t0) / 60, 1)}


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data-root", default=os.getcwd(),
                    help="directory holding the h5ad, batch-ledger.csv, "
                         "processing_manifest.json and all pipeline outputs "
                         "(default: current directory)")
    ap.add_argument("--tissues", nargs="+", help="subset of tissue IDs to run")
    ap.add_argument("--force", action="store_true", help="redo tissues marked done")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--keep-staging", action="store_true")
    ap.add_argument("--keep-merged", action="store_true",
                    help="keep merged_tifs/*.ome.tif after prep")
    ap.add_argument("--merge-level", type=int, default=0,
                    help="pyramid level for the post-Xenium merge (0 = full res)")
    ap.add_argument("--invert", action="append", default=[], metavar="NAME",
                    help="invert this round in every tissue (brightfield/H&E); "
                         "per-tissue rounds can also carry \"invert\": true")
    ap.add_argument("--anndata", type=str, help='Path to assembled anndata object as h5ad.')
    args = ap.parse_args()
    set_data_root(args.data_root)

    manifest = load_json(MANIFEST, None)
    if manifest is None:
        sys.exit(f"{MANIFEST} missing; run batch_pipeline/build_manifest.py from the "
                 f"data root (or check --data-root)")
    tissues = manifest["tissues"]
    if args.tissues:
        unknown = set(args.tissues) - set(tissues)
        if unknown:
            sys.exit(f"unknown tissues: {sorted(unknown)}")
        tissues = {t: tissues[t] for t in args.tissues}

    for d in (STAGING, MERGED_DIR, LOG_DIR, APP_READY):
        os.makedirs(d, exist_ok=True)

    state = load_json(STATE, {"tissues": {}, "manifest": {}})
    # seed the master manifest from whatever is already in APP_READY (e.g. the
    # earlier manual TIS02794-001-008 run) so it isn't lost on the first fold
    if not state["manifest"]:
        state["manifest"] = load_json(
            os.path.join(APP_READY, "tissue-set-manifest.json"), {})

    subject_meta = ledger_subject_metadata()

    todo = []
    for tis, info in tissues.items():
        st = state["tissues"].get(tis, {})
        if st.get("status") == "done" and not args.force:
            continue
        todo.append((tis, info))

    print(f"{len(todo)} tissue(s) to process "
          f"({sum(1 for _, i in todo if i['rounds'])} with post-Xenium rounds); "
          f"{free_gb(ROOT):.0f} GB free")
    if args.dry_run:
        for tis, info in todo:
            rd = ", ".join(r["name"] for r in info["rounds"]) or "-"
            print(f"  {tis:24s} {info['tar_bytes']/2**30:6.1f} GB  rounds: {rd}")
        return

    failures = 0
    for n, (tis, info) in enumerate(todo, 1):
        print(f"\n=== [{n}/{len(todo)}] {tis} "
              f"({datetime.now().strftime('%H:%M')}) ===", flush=True)
        state["tissues"][tis] = {"status": "running",
                                 "started": datetime.now().isoformat()}
        save_json(STATE, state)
        try:
            res = process_tissue(tis, info, state, subject_meta, args)
            state["tissues"][tis].update(status="done", **res)
            print(f"  [{tis}] DONE in {res['minutes']} min (uuid {res['uuid']})")
        except Exception as e:
            failures += 1
            state["tissues"][tis].update(status="failed", error=str(e))
            print(f"  [{tis}] FAILED: {e}", file=sys.stderr)
            # leave staging in place for post-mortem only if asked
            if not args.keep_staging:
                shutil.rmtree(os.path.join(STAGING, tis), ignore_errors=True)
        finally:
            state["tissues"][tis]["finished"] = datetime.now().isoformat()
            save_json(STATE, state)

    done = sum(1 for s in state["tissues"].values() if s.get("status") == "done")
    print(f"\n=== pipeline finished: {done} done, {failures} failed this run ===")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
