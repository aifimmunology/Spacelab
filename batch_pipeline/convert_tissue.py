#!/usr/bin/env python3
"""Turn Xenium runs -- plus any number of post-Xenium images -- into app-ready
tissues, described by one config JSON.

Per tissue it does what used to be four manual steps:

  1. prep_xenium_data.py                          cells + transcripts + manifest
  2. merge_post_xenium.py --out <uuid>.zarr       morphology + warped rounds,
                                                  straight into the OME-Zarr the
                                                  app reads (no intermediate
                                                  OME-TIFF, no bioformats2raw)
  3. finalize_zarr_metadata_and_thumbnail()       data-driven contrast + thumbnail
  4. fold the tissue into tissue-set-manifest.json

This is the only entry point, and --jobs is the only way in: every input is
named explicitly in the config, so a conversion is reproducible from that file
alone and nothing is inferred from filenames.

  python convert_tissue.py --jobs config.json -o ~/data/cohort

Config
------
  {
    "anndata": "combined_tissues.h5ad",
    "description": "LN aging cohort",
    "tissues": [
      {"tissue_id": "TIS10736-002-001",
       "xenium_dir": "staging/TIS10736-002-001",
       "rounds": [
         {"name": "T1", "tif": "T1.ome.tif", "matrices": ["T1_matrix.csv"]},
         {"name": "T2", "tif": "T2.ome.tif",
          "matrices": ["T2_upper.csv", "T2_lower.csv"]},
         {"name": "HE", "tif": "he_aligned.ome.tif"}
       ]},
      {"tissue_id": "TIS02790-001",
       "xenium_dir": "staging/TIS02790-001",
       "description": "no post-Xenium imaging",
       "anndata": "just_this_one.h5ad"}
    ]
  }

anndata, cell_labels and description at the top level are defaults every tissue
inherits; the same key on a tissue overrides it. (cell_levels is still accepted
but ignored: the cell-type hierarchy is set in the manifest, as cellTypeHierarchy.) Only tissue_id and
xenium_dir are required. A bare JSON list of tissues works too, when there are
no shared defaults.

Writes <output>_app_ready/<uuid>-spatial-viz.zarr per tissue, plus the
tissue-set-manifest.json the app mounts at /spatial_data_dir. Runs are
resumable: tissues already marked done in <output>_state.json are skipped
unless --force. Use --dry-run first to see what the config resolved to.

Input states it absorbs, without being told which one it has:

  * classic Xenium output, or a new-style all-.zarr.zip bundle (a classic
    shim is built automatically via data/make_classic_inputs.py)
  * a round with a Xenium Explorer alignment matrix gets warped onto the
    morphology grid; a round with no "matrices" is taken to be already
    aligned and resampled as-is
  * one master .h5ad covering many tissues (split by its 'sample' obs
    column; sample id == tissue_id), a per-tissue .h5ad, or none at all
    (labels fall back to the run's own clusterings)

"invert": true on a round flips a brightfield round so dark tissue reads bright
over the fluorescence channels; leave it off for true-colour H&E.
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
    """A jobs.json round -> the --round / --invert arguments for the merge.
    A round with no matrices is already on the morphology pixel grid; the
    merge resamples it with the identity."""
    name = rnd["name"]
    matrices = rnd.get("matrices") or ([rnd["matrix"]] if rnd.get("matrix") else [])
    spec = f"{name}={os.path.expanduser(rnd['tif'])}"
    if matrices:
        spec += "=" + ",".join(os.path.expanduser(m) for m in matrices)
    return spec, bool(rnd.get("invert"))


SHARED_KEYS = ("anndata", "cell_labels", "cell_levels", "description")


def load_config(path):
    """Read the config JSON and return one fully-resolved job per tissue.

    Top-level anndata/cell_labels/cell_levels/description are defaults every
    tissue inherits; the same key on a tissue overrides it. Resolving them here
    means convert() only ever reads the job, never the command line."""
    with open(path) as f:
        cfg = json.load(f)
    if isinstance(cfg, list):        # a bare list of tissues, no shared defaults
        cfg = {"tissues": cfg}
    tissues = cfg.get("tissues")
    if not tissues:
        raise SystemExit(f"{path}: no 'tissues' to convert")
    unknown = set(cfg) - set(SHARED_KEYS) - {"tissues"}
    if unknown:
        raise SystemExit(f"{path}: unknown top-level key(s): {sorted(unknown)}")

    jobs = []
    for t in tissues:
        for key in ("tissue_id", "xenium_dir"):
            if key not in t:
                raise SystemExit(f"{path}: tissue missing {key!r}: {t}")
        job = {k: cfg[k] for k in SHARED_KEYS if k in cfg}
        job.update(t)
        jobs.append(job)
    ids = [j["tissue_id"] for j in jobs]
    dupes = sorted({i for i in ids if ids.count(i) > 1})
    if dupes:
        raise SystemExit(f"{path}: duplicate tissue_id(s): {dupes}")
    return jobs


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
    hits = [u for u, e in manifest.items()
            if isinstance(e, dict) and e.get("majorLabel") == tissue_id]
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


def fold_manifest(app_ready, saved_manifest, drop_label=None):
    """Put back the manifest entries prep overwrote, and return the result.

    prep_xenium_data.py rewrites tissue-set-manifest.json with only the tissues
    of its own run, so unless every earlier tissue is folded back in here it
    silently loses its card. This has to run on the failure path too: a tissue
    that dies after prep leaves the manifest holding nothing but itself.

    drop_label removes the tissue with that majorLabel (see find_uuid, which
    resolves a tissue the same way) — used when a conversion did not finish, so
    a zarr with no image or thumbnail never becomes a card.
    """
    path = os.path.join(app_ready, "tissue-set-manifest.json")
    merged = dict(saved_manifest)
    merged.update(load_json(path, {}))
    if drop_label:
        for uuid in [u for u, e in merged.items()
                     if isinstance(e, dict) and e.get("majorLabel") == drop_label]:
            merged.pop(uuid)
    save_json(path, merged)
    return merged


def finalize_and_fold(app_ready, uuid, saved_manifest):
    """Recompute contrast windows + thumbnail from the image that now exists,
    then fold this tissue into the manifest without losing the others.

    prep_xenium_data.py reads channel metadata before the image is written, so
    the channels have to be re-read here as well. The contrast/thumbnail logic
    itself is prep's, not a second copy of it.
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

    merged = fold_manifest(app_ready, saved_manifest)
    if uuid in merged:
        merged[uuid]["channels"] = prep.read_channels_from_zarr(zarr_dir)
        save_json(os.path.join(app_ready, "tissue-set-manifest.json"), merged)
    return len(merged[uuid].get("channels", []))


# -------------------------------------------------------------------- tissue

def convert(job, a, app_ready, log_dir):
    tis = job["tissue_id"]
    xdir = os.path.expanduser(job["xenium_dir"])
    if not os.path.isdir(xdir):
        raise RuntimeError(f"xenium_dir does not exist: {xdir}")
    log_path = os.path.join(log_dir, f"{tis}.log")
    rounds = job.get("rounds") or []
    t0 = time.time()

    # a new-style all-zarr.zip bundle gets a classic-layout shim that both
    # prep and the merge then read in its place
    xdir = ensure_classic_inputs(xdir, a.output, tis, log_path)

    # prep overwrites the manifest with only its own tissues; keep the rest
    saved_manifest = load_json(
        os.path.join(app_ready, "tissue-set-manifest.json"), {})

    try:
        # 1. cells + transcripts (the image is written separately, in step 2)
        cmd = [sys.executable, PREP, "-d", xdir, "-t", tis, "-o", a.output]
        if job.get("description"):
            cmd += ["--description", job["description"]]
        for flag, key in (("-a", "anndata"), ("-l", "cell_labels")):
            if job.get(key):
                cmd += [flag, os.path.expanduser(job[key])]
        if job.get("cell_levels"):
            print(f"  [{tis}] cell_levels is ignored: set cellTypeHierarchy in the manifest",
                  flush=True)
        run(cmd, log_path, "prep_xenium_data.py")

        uuid = find_uuid(app_ready, tis)
        zarr_dir = os.path.join(app_ready, f"{uuid}{ZARR_SUFFIX}")
        print(f"  [{tis}] uuid {uuid}", flush=True)

        # 2. morphology + warped rounds, straight into the app-ready zarr
        if a.skip_image:
            print(f"  [{tis}] --skip-image: leaving the image alone", flush=True)
            fold_manifest(app_ready, saved_manifest)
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
    except Exception:
        fold_manifest(app_ready, saved_manifest, drop_label=tis)
        raise

    return {"uuid": uuid, "rounds": [r["name"] for r in rounds],
            "minutes": round((time.time() - t0) / 60, 1)}


def main():
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-o", "--output", required=True,
                    help="output base; app-ready tissues land in "
                         "<output>_app_ready (same convention as prep -o)")
    ap.add_argument("--jobs", required=True, metavar="CONFIG.json",
                    help="the config JSON describing what to convert "
                         "(see above); the only way in")
    ap.add_argument("--tissues", nargs="+",
                    help="convert only these tissue_ids from the config")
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
    a = ap.parse_args()

    jobs = load_config(a.jobs)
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
