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

Input states it absorbs, without being told which one it has:

  * classic Xenium output, or a new-style all-.zarr.zip bundle (a classic
    shim is built automatically via data/make_classic_inputs.py)
  * post-Xenium rounds with a Xenium Explorer alignment matrix (they get
    warped), or already aligned (no matrix -> resampled as-is)
  * one master .h5ad covering many tissues (split by its 'sample' obs
    column; sample id == tissue_id), a per-tissue .h5ad, or none at all
    (labels fall back to the run's own clusterings)

Discovery
---------
Point it at a directory, tell it your matrix naming convention, and let it
work out the rest:

  python convert_tissue.py --discover ~/data/HE_test_data \
      --matrix-pattern '{stem}alignment.csv' -o ~/data/kidney --dry-run
  python convert_tissue.py --discover ~/data/HE_test_data \
      --matrix-pattern '{stem}alignment.csv' -o ~/data/kidney

Discovery finds every Xenium run under the directory (dedupes shims of the
same run), pairs each *.ome.tif to the run sharing its filename prefix, and
maps a master .h5ad onto the tissues. Alignment matrices are matched ONLY by
the --matrix-pattern templates you pass ({stem} = the image filename without
.ome.tif, {dir} = its directory, globs allowed); no filename convention is
assumed, and an image with no matched matrix is treated as pre-aligned. What
it decided is printed and written to <output>_jobs.json -- tweak that and
re-run with --jobs if it guessed wrong.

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
     "anndata": "combined_tissues.h5ad",
     "rounds": [
       {"name": "T1", "tif": "T1.ome.tif", "matrices": ["T1_matrix.csv"]},
       {"name": "T2", "tif": "T2.ome.tif",
        "matrices": ["T2_upper.csv", "T2_lower.csv"]},
       {"name": "HE", "tif": "he_aligned.ome.tif"}
     ]},
    {"tissue_id": "TIS02790-001", "xenium_dir": "staging/TIS02790-001"}
  ]

Every key except tissue_id and xenium_dir is optional; a round without
"matrices" is already on the morphology grid; "invert": true flips a
brightfield round (leave it off for true-colour H&E); "anndata" overrides the
global -a for one tissue. Runs are resumable: tissues already marked done in
<out>_state.json are skipped unless --force.
"""

import argparse
import glob
import json
import os
import re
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
    """A jobs.json round -> the --round / --invert arguments for the merge.
    A round with no matrices is already on the morphology pixel grid; the
    merge resamples it with the identity."""
    name = rnd["name"]
    matrices = rnd.get("matrices") or ([rnd["matrix"]] if rnd.get("matrix") else [])
    spec = f"{name}={os.path.expanduser(rnd['tif'])}"
    if matrices:
        spec += "=" + ",".join(os.path.expanduser(m) for m in matrices)
    return spec, bool(rnd.get("invert"))


def load_jobs(a):
    if a.discover:
        return discover_jobs(a.discover, a.matrix_pattern)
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
        parts = spec.split("=", 2)
        if len(parts) < 2:
            raise SystemExit(f"--round must be NAME=TIF[=MATRIX[,MATRIX2]]: "
                             f"{spec!r}")
        name, tif = parts[0], parts[1]
        mtx = parts[2].split(",") if len(parts) == 3 and parts[2] else []
        rounds.append({"name": name, "tif": tif, "matrices": mtx,
                       "invert": name in a.invert})
    return [{
        "tissue_id": a.tissue_id or os.path.basename(
            os.path.abspath(a.xenium_dir)),
        "xenium_dir": a.xenium_dir,
        "description": a.description,
        "rounds": rounds,
    }]


# ---------------------------------------------------------------- input states

def classic_ready(d):
    """prep_xenium_data.py reads the classic Xenium layout directly."""
    return (os.path.exists(os.path.join(d, "transcripts.parquet"))
            and os.path.exists(os.path.join(d, "cell_feature_matrix.h5")))


def needs_classic_shim(d):
    """Newer Xenium software ships everything as .zarr.zip; those bundles get
    a classic-layout shim built by data/make_classic_inputs.py first."""
    zips = ("cells.zarr.zip", "cell_feature_matrix.zarr.zip",
            "transcripts.zarr.zip")
    return (all(os.path.exists(os.path.join(d, z)) for z in zips)
            and not classic_ready(d))


def ensure_classic_inputs(xdir, out_base, tis, log_path):
    """Return a directory prep can read for this run: the run itself when it is
    classic, else a shim under <out>_shims/<tissue_id> (symlinks + a few
    rebuilt files; cheap to keep, resumable). The shim also symlinks
    morphology_focus, so the merge reads it too."""
    if not needs_classic_shim(xdir):
        return xdir
    shim = os.path.join(f"{out_base}_shims", tis)
    print(f"  [{tis}] all-zarr.zip bundle; building classic-layout shim "
          f"-> {shim}", flush=True)
    run([sys.executable, os.path.join(REPO, "data", "make_classic_inputs.py"),
         "--xenium-dir", xdir, "--out", shim],
        log_path, "make_classic_inputs.py")
    return shim


# ------------------------------------------------------------------ discovery

def _common_prefix_len(a, b):
    n = 0
    for x, y in zip(a.lower(), b.lower()):
        if x != y:
            break
        n += 1
    return n


def tissue_id_of(run_dir):
    """Default card label: the run dir's name without the export suffix. A shim
    dir symlinks experiment.xenium from the real bundle, so name the tissue
    after the bundle, not the shim."""
    exp = os.path.join(run_dir, "experiment.xenium")
    if os.path.islink(exp):
        run_dir = os.path.dirname(os.path.realpath(exp))
    base = os.path.basename(os.path.abspath(run_dir))
    for suf in ("_xe_outs", "_xenium_outs", "_outs", "_xe"):
        if base.lower().endswith(suf):
            return base[: -len(suf)]
    return base


def _find_matrix(img, patterns):
    """The alignment matrix for a post-Xenium image, located ONLY by the
    user-supplied --matrix-pattern templates -- no naming convention is
    assumed. {stem} is the image filename without .ome.tif(f), {dir} its
    directory; globs are allowed. Relative patterns resolve next to the
    image. First pattern with a match wins; several matches under one
    pattern all apply (a tissue aligned in pieces)."""
    d = os.path.dirname(img)
    stem = re.sub(r"\.ome\.tiff?$", "", os.path.basename(img), flags=re.I)
    for pat in patterns:
        p = pat.format(stem=stem, dir=d)
        if not os.path.isabs(p):
            p = os.path.join(d, p)
        hits = sorted(glob.glob(p))
        if hits:
            return hits
    return []


def discover_jobs(root, matrix_patterns=()):
    """Scan a directory tree and assemble the jobs list: every Xenium run under
    it (classic or all-zarr.zip), each post-Xenium OME-TIFF paired to the run
    sharing its name prefix, and any master .h5ad mapped to the tissues.
    Alignment matrices are paired only through the user-supplied
    --matrix-pattern templates -- no filename convention is assumed; an image
    with no matched matrix is treated as pre-aligned. Prints every decision;
    --dry-run shows the result without converting."""
    root = os.path.abspath(os.path.expanduser(root))
    if not os.path.isdir(root):
        raise SystemExit(f"--discover dir does not exist: {root}")

    # Xenium runs: every dir holding an experiment.xenium; nothing inside a
    # run is another run. A shim dir symlinks experiment.xenium from its
    # source bundle, so runs are deduped on its realpath, keeping a
    # classic-ready copy when there is one (no shim rebuild needed).
    by_exp = {}
    all_run_dirs = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames.sort()
        if "experiment.xenium" in filenames:
            all_run_dirs.append(dirpath)
            key = os.path.realpath(os.path.join(dirpath, "experiment.xenium"))
            kept = by_exp.get(key)
            if kept is None or (classic_ready(dirpath)
                                and not classic_ready(kept)):
                by_exp[key] = dirpath
            dirnames[:] = []
    runs = sorted(by_exp.values())
    if not runs:
        raise SystemExit(f"no Xenium runs (experiment.xenium) under {root}")

    def inside_run(path):
        # every run copy counts, deduped or not: a bundle's own imagery
        # (morphology_focus etc.) is never a post-Xenium round
        return any(path == r or path.startswith(r + os.sep)
                   for r in all_run_dirs)

    # everything outside the runs: post-Xenium images and master anndata
    images, h5ads = [], []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames.sort()
        if inside_run(dirpath):
            dirnames[:] = []
            continue
        for f in sorted(filenames):
            if f.lower().endswith((".ome.tif", ".ome.tiff")):
                images.append(os.path.join(dirpath, f))
            elif f.lower().endswith(".h5ad"):
                h5ads.append(os.path.join(dirpath, f))

    jobs = [{"tissue_id": tissue_id_of(r), "xenium_dir": r, "rounds": []}
            for r in runs]

    if images and not matrix_patterns:
        print("no --matrix-pattern given: every discovered image is treated "
              "as pre-aligned (already on the morphology grid)")

    for img in images:
        base = os.path.basename(img)
        stem = re.sub(r"\.ome\.tiff?$", "", base, flags=re.I)
        # match on the tissue id too: the kept run dir may be a shim whose
        # name (e.g. prep_input) shares nothing with the image
        scores = [max(_common_prefix_len(base,
                                         os.path.basename(j["xenium_dir"])),
                      _common_prefix_len(base, j["tissue_id"]))
                  for j in jobs]
        best = max(range(len(jobs)), key=lambda i: scores[i])
        if len(jobs) > 1 and scores[best] < 4:
            print(f"  ? {base}: shares no name prefix with any run; skipped "
                  f"(add it to the jobs file by hand)")
            continue
        job = jobs[best]
        leftover = stem[_common_prefix_len(stem, job["tissue_id"]):].strip("_-. ")
        name = (re.sub(r"_?image$", "", leftover).strip("_-. ")
                or f"R{len(job['rounds']) + 1}")
        matrices = _find_matrix(img, matrix_patterns)
        if matrix_patterns and not matrices:
            print(f"  ? {base}: no --matrix-pattern matched; treating as "
                  f"pre-aligned")
        job["rounds"].append({"name": name.upper(), "tif": img,
                              "matrices": matrices})

    if len(h5ads) == 1:
        for j in jobs:
            j["anndata"] = h5ads[0]
    elif h5ads:
        taken = set()
        for j in jobs:
            hits = [h for h in h5ads
                    if j["tissue_id"].lower() in os.path.basename(h).lower()]
            if len(hits) == 1:
                j["anndata"] = hits[0]
                taken.add(hits[0])
        for h in h5ads:
            if h not in taken:
                print(f"  ? {os.path.basename(h)}: names no tissue_id; "
                      f"ignored (pass -a to use it)")

    print(f"discovered {len(jobs)} run(s) under {root}:")
    for j in jobs:
        rounds = ", ".join(
            r["name"] + ("" if r["matrices"] else " (pre-aligned)")
            for r in j["rounds"]) or "-"
        extra = " shim needed" if needs_classic_shim(j["xenium_dir"]) else ""
        ann = os.path.basename(j["anndata"]) if j.get("anndata") else "-"
        print(f"  {j['tissue_id']:40s} rounds: {rounds:24s} "
              f"anndata: {ann}{extra}")
    return jobs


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

    # a new-style all-zarr.zip bundle gets a classic-layout shim that both
    # prep and the merge then read in its place
    xdir = ensure_classic_inputs(xdir, a.output, tis, log_path)

    # prep overwrites the manifest with only its own tissues; keep the rest
    saved_manifest = load_json(
        os.path.join(app_ready, "tissue-set-manifest.json"), {})

    # 1. cells + transcripts (the image is written separately, in step 2)
    cmd = [sys.executable, PREP, "-d", xdir, "-t", tis, "-o", a.output,
           "--skip-tiff-processing"]
    if job.get("description") or a.description:
        cmd += ["--description", job.get("description") or a.description]
    for flag, val in (("-a", job.get("anndata") or a.anndata),
                      ("-l", job.get("cell_labels") or a.cell_labels)):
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
    ap.add_argument("--discover", metavar="DIR",
                    help="scan DIR for Xenium runs, post-Xenium images and a "
                         "master .h5ad, and convert what it finds; writes the "
                         "resolved jobs to <output>_jobs.json (check with "
                         "--dry-run first)")
    ap.add_argument("--matrix-pattern", action="append", default=[],
                    metavar="TEMPLATE",
                    help="with --discover: where a round's alignment matrix "
                         "lives -- {stem} is the image filename without "
                         ".ome.tif, {dir} its directory, globs allowed, "
                         "relative paths resolve next to the image (e.g. "
                         "'{stem}*alignment*.csv'). Repeatable; first pattern "
                         "with a match wins; an image with no match is treated "
                         "as pre-aligned. No filename convention is assumed "
                         "when this is omitted.")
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
    if a.discover:
        # keep what discovery decided, so it can be tweaked and re-run --jobs
        save_json(f"{out_base}_jobs.json", jobs)
        print(f"resolved jobs written to {out_base}_jobs.json")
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
