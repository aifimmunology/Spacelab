#!/usr/bin/env python3
"""One command to turn a Xenium run -- plus any number of aligned post-Xenium
images -- into an app-ready tissue.

Does what used to be four manual steps:

  1. prep_xenium_data.py --skip-tiff-processing   cells + transcripts + manifest
  2. merge_post_xenium.py --out <uuid>.zarr       morphology + warped rounds,
                                                  straight into the OME-Zarr the
                                                  app reads (no intermediate
                                                  OME-TIFF, no bioformats2raw)
  3. finalize_zarr_metadata_and_thumbnail()       data-driven contrast + thumbnail
  4. fold the tissue into tissue-set-manifest.json

Unlike run_pipeline.py this needs no processing_manifest.json, no batch ledger,
no GCS and no assembled h5ad -- just a directory of Xenium output. Use
run_pipeline.py for the LN_Aging-style batch that has all of those.

Single tissue
-------------
  python convert_tissue.py \
      --xenium-dir ~/data/Xenium_V1_Human_Kidney_FFPE_Protein_xe_outs \
      --tissue-id Xenium_V1_Human_Kidney_FFPE_Protein \
      --round HE=~/data/he_image.ome.tif=~/data/he_imagealignment.csv \
      --invert HE \
      --description "Human kidney FFPE protein panel with aligned H&E" \
      -o ~/data/kidney

Writes ~/data/kidney_app_ready/<uuid>-spatial-viz.zarr (+ manifest), the layout
the app mounts at /spatial_data_dir.

Many tissues
------------
  python convert_tissue.py --jobs jobs.json -o ~/data/cohort

where jobs.json is a list of tissues:

  [
    {"tissue_id": "TIS10736-002-001",
     "xenium_dir": "staging/TIS10736-002-001",
     "description": "...",
     "rounds": [
       {"name": "T1", "tif": "T1.ome.tif", "matrices": ["T1_matrix.csv"]},
       {"name": "T2", "tif": "T2.ome.tif",
        "matrices": ["T2_upper.csv", "T2_lower.csv"]}
     ]},
    {"tissue_id": "TIS02790-001", "xenium_dir": "staging/TIS02790-001"}
  ]

Every key except tissue_id and xenium_dir is optional; "invert": true on a round
flips a brightfield/H&E round. Runs are resumable: tissues already marked done
in <out>_state.json are skipped unless --force.
"""

import argparse
import json
import os
import subprocess
import sys
import time
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
PREP = os.path.join(REPO, "data", "prep_xenium_data.py")
MERGE = os.path.join(HERE, "merge_post_xenium.py")
ZARR_SUFFIX = "-spatial-viz.zarr"


# ----------------------------------------------------------------------- jobs

def round_args(rnd):
    """A jobs.json round -> the --round / --invert arguments for the merge."""
    name = rnd["name"]
    matrices = rnd.get("matrices") or ([rnd["matrix"]] if rnd.get("matrix") else [])
    if not matrices:
        raise SystemExit(f"round {name!r} has no 'matrices'")
    spec = f"{name}={os.path.expanduser(rnd['tif'])}=" + \
        ",".join(os.path.expanduser(m) for m in matrices)
    return spec, bool(rnd.get("invert"))


def load_jobs(a):
    if a.jobs:
        with open(a.jobs) as f:
            jobs = json.load(f)
        if isinstance(jobs, dict):          # allow {"tissues": [...]}
            jobs = jobs.get("tissues", [])
        for j in jobs:
            for key in ("tissue_id", "xenium_dir"):
                if key not in j:
                    raise SystemExit(f"job missing {key!r}: {j}")
        return jobs
    if not a.xenium_dir:
        raise SystemExit("need --xenium-dir (single tissue) or --jobs (several)")
    rounds = []
    for spec in a.rounds:
        name, tif, mtx = spec.split("=", 2)
        rounds.append({"name": name, "tif": tif, "matrices": mtx.split(","),
                       "invert": name in a.invert})
    return [{
        "tissue_id": a.tissue_id or os.path.basename(
            os.path.abspath(a.xenium_dir)),
        "xenium_dir": a.xenium_dir,
        "description": a.description,
        "rounds": rounds,
    }]


# ------------------------------------------------------------------- plumbing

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


def run(cmd, log_path, label):
    """Run a subprocess, streaming to both the terminal and the tissue log."""
    print(f"  $ {' '.join(cmd)}", flush=True)
    with open(log_path, "a") as lf:
        lf.write(f"\n===== {datetime.now().isoformat()} $ {' '.join(cmd)}\n")
        lf.flush()
        p = subprocess.Popen(cmd, stdout=subprocess.PIPE,
                             stderr=subprocess.STDOUT, text=True, bufsize=1)
        for line in p.stdout:
            lf.write(line)
            sys.stdout.write(f"    | {line}")
        rc = p.wait()
    if rc:
        raise RuntimeError(f"{label} failed (rc={rc}); see {log_path}")


def find_uuid(app_ready, tissue_id):
    """The uuid prep just assigned this tissue. Local runs get a fresh uuid4
    per run, so it can only be read back out of the manifest prep wrote."""
    manifest = load_json(os.path.join(app_ready, "tissue-set-manifest.json"), {})
    hits = [u for u, e in manifest.items() if e.get("majorLabel") == tissue_id]
    if not hits:
        raise RuntimeError(
            f"prep wrote no manifest entry for {tissue_id!r} in {app_ready}")
    return sorted(hits)[-1]


def pinned_windows(zattrs_path):
    """Windows the merge asked to keep: an RGB round's three bands share one
    window on purpose (see merge_post_xenium.write_ngff_metadata), and prep's
    per-channel percentile recompute would pull them apart again."""
    zattrs = load_json(zattrs_path, {})
    return {i: ch["window"]
            for i, ch in enumerate(zattrs.get("omero", {}).get("channels", []))
            if ch.get("preserveWindow") and "window" in ch}


def restore_windows(zattrs_path, pinned):
    if not pinned:
        return
    zattrs = load_json(zattrs_path, {})
    channels = zattrs.get("omero", {}).get("channels", [])
    for i, window in pinned.items():
        if i < len(channels):
            channels[i]["window"] = window
    save_json(zattrs_path, zattrs)


def finalize_and_fold(app_ready, uuid, saved_manifest):
    """Recompute contrast windows + thumbnail from the image that now exists,
    then fold this tissue into the manifest without losing the others.

    prep_xenium_data.py rewrites tissue-set-manifest.json with only the tissues
    of its own run, and it reads channel metadata before the image is written,
    so both have to be restored here. The contrast/thumbnail logic itself is
    prep's, not a second copy of it.
    """
    sys.path.insert(0, os.path.join(REPO, "data"))
    import prep_xenium_data as prep     # noqa: E402  (needs sys.path above)

    zarr_dir = os.path.join(app_ready, f"{uuid}{ZARR_SUFFIX}")
    zattrs_path = os.path.join(zarr_dir, "0", ".zattrs")
    pinned = pinned_windows(zattrs_path)
    prep.finalize_zarr_metadata_and_thumbnail(zarr_dir)
    restore_windows(zattrs_path, pinned)
    if pinned:
        print(f"  kept the shared display window on {len(pinned)} "
              f"true-colour channel(s)", flush=True)

    path = os.path.join(app_ready, "tissue-set-manifest.json")
    fresh = load_json(path, {})
    merged = dict(saved_manifest)
    merged.update(fresh)
    if uuid in merged:
        merged[uuid]["channels"] = prep.read_channels_from_zarr(zarr_dir)
    save_json(path, merged)
    return len(merged[uuid].get("channels", []))


# -------------------------------------------------------------------- tissue

def convert(job, a, app_ready, log_dir):
    tis = job["tissue_id"]
    xdir = os.path.expanduser(job["xenium_dir"])
    if not os.path.isdir(xdir):
        raise RuntimeError(f"--xenium-dir does not exist: {xdir}")
    log_path = os.path.join(log_dir, f"{tis}.log")
    rounds = job.get("rounds") or []
    t0 = time.time()

    # prep overwrites the manifest with only its own tissues; keep the rest
    saved_manifest = load_json(
        os.path.join(app_ready, "tissue-set-manifest.json"), {})

    # 1. cells + transcripts (the image is written separately, in step 2)
    cmd = [sys.executable, PREP, "-d", xdir, "-t", tis, "-o", a.output,
           "--skip-tiff-processing"]
    if job.get("description") or a.description:
        cmd += ["--description", job.get("description") or a.description]
    for flag, val in (("-a", a.anndata), ("-l", a.cell_labels)):
        if val:
            cmd += [flag, val]
    if a.cell_levels:
        cmd += ["--cell-levels", *a.cell_levels]
    if a.metadata:
        cmd += ["-m", *a.metadata]
    run(cmd, log_path, "prep_xenium_data.py")

    uuid = find_uuid(app_ready, tis)
    zarr_dir = os.path.join(app_ready, f"{uuid}{ZARR_SUFFIX}")
    print(f"  [{tis}] uuid {uuid}", flush=True)

    # 2. morphology + warped rounds, straight into the app-ready zarr
    if a.skip_image:
        print(f"  [{tis}] --skip-image: leaving the image alone", flush=True)
    else:
        cmd = [sys.executable, MERGE, "--xenium-dir", xdir,
               "--out", zarr_dir, "--level", str(a.level),
               "--workers", str(a.workers), "--order", str(a.order),
               "--min-free-gb", str(a.min_free_gb)]
        if a.levels:
            cmd += ["--levels", str(a.levels)]
        for rnd in rounds:
            spec, invert = round_args(rnd)
            cmd += ["--round", spec]
            if invert:
                cmd += ["--invert", rnd["name"]]
        run(cmd, log_path, "merge_post_xenium.py")

        # 3 + 4. contrast, thumbnail, manifest
        n_ch = finalize_and_fold(app_ready, uuid, saved_manifest)
        print(f"  [{tis}] finalized {n_ch} channels", flush=True)

    return {"uuid": uuid, "rounds": [r["name"] for r in rounds],
            "minutes": round((time.time() - t0) / 60, 1)}


def main():
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-o", "--output", required=True,
                    help="output base; app-ready tissues land in "
                         "<output>_app_ready (same convention as prep -o)")
    ap.add_argument("--xenium-dir", help="single tissue: the Xenium run output")
    ap.add_argument("--tissue-id", help="card label (default: --xenium-dir name)")
    ap.add_argument("--round", dest="rounds", action="append", default=[],
                    metavar="NAME=TIF=MATRIX[,MATRIX2]",
                    help="a post-Xenium round to align; repeatable")
    ap.add_argument("--invert", action="append", default=[], metavar="NAME",
                    help="invert this round (brightfield/H&E); repeatable")
    ap.add_argument("--description", default="",
                    help="text shown on the tissue card")
    ap.add_argument("--jobs", help="JSON list of tissues to convert (see above)")
    ap.add_argument("--tissues", nargs="+",
                    help="with --jobs: only these tissue_ids")
    ap.add_argument("--force", action="store_true",
                    help="redo tissues already marked done")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--skip-image", action="store_true",
                    help="cells/transcripts only, leave the image untouched")
    ap.add_argument("--level", type=int, default=0,
                    help="morphology pyramid level to build from (0 = full res)")
    ap.add_argument("--levels", type=int, default=0,
                    help="how many pyramid levels to write; 0 = all (default)")
    ap.add_argument("--order", type=int, default=1,
                    help="warp interpolation: 1=bilinear (default), 3=cubic")
    ap.add_argument("--workers", type=int, default=min(16, os.cpu_count() or 8))
    ap.add_argument("--min-free-gb", type=float, default=4.0)
    ap.add_argument("-a", "--anndata", help="passed through to prep")
    ap.add_argument("-l", "--cell-labels", help="passed through to prep")
    ap.add_argument("--cell-levels", nargs="+", help="passed through to prep")
    ap.add_argument("-m", "--metadata", nargs="+", help="passed through to prep")
    a = ap.parse_args()

    jobs = load_jobs(a)
    if a.tissues:
        unknown = set(a.tissues) - {j["tissue_id"] for j in jobs}
        if unknown:
            raise SystemExit(f"unknown tissues: {sorted(unknown)}")
        jobs = [j for j in jobs if j["tissue_id"] in a.tissues]

    out_base = os.path.abspath(os.path.expanduser(a.output.rstrip("/")))
    a.output = out_base
    app_ready = f"{out_base}_app_ready"
    log_dir = f"{out_base}_logs"
    state_path = f"{out_base}_state.json"
    for d in (app_ready, log_dir):
        os.makedirs(d, exist_ok=True)
    state = load_json(state_path, {"tissues": {}})

    todo = [j for j in jobs
            if a.force or state["tissues"].get(j["tissue_id"], {}).get("status")
            != "done"]
    print(f"{len(todo)}/{len(jobs)} tissue(s) to convert -> {app_ready}")
    if a.dry_run:
        for j in todo:
            rnd = ", ".join(r["name"] for r in j.get("rounds") or []) or "-"
            print(f"  {j['tissue_id']:28s} rounds: {rnd}")
        return

    failures = 0
    for n, job in enumerate(todo, 1):
        tis = job["tissue_id"]
        print(f"\n=== [{n}/{len(todo)}] {tis} "
              f"({datetime.now().strftime('%H:%M')}) ===", flush=True)
        state["tissues"][tis] = {"status": "running",
                                 "started": datetime.now().isoformat()}
        save_json(state_path, state)
        try:
            res = convert(job, a, app_ready, log_dir)
            state["tissues"][tis].update(status="done", **res)
            print(f"  [{tis}] DONE in {res['minutes']} min (uuid {res['uuid']})")
        except Exception as e:
            failures += 1
            state["tissues"][tis].update(status="failed", error=str(e))
            print(f"  [{tis}] FAILED: {e}", file=sys.stderr)
        finally:
            state["tissues"][tis]["finished"] = datetime.now().isoformat()
            save_json(state_path, state)

    done = sum(1 for s in state["tissues"].values() if s.get("status") == "done")
    print(f"\n=== {done} tissue(s) done, {failures} failed this run ===")
    print(f"app-ready data: {app_ready}")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
