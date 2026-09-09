#!/usr/bin/env python3
"""Summarize a batch_pipeline run: what is done, what failed, what is left.

    python3 pipeline_status.py [--data-root DIR] [--log-lines N] [--json]

Reads processing_manifest.json (written by batch_pipeline/build_manifest.py) and
pipeline_state.json (written by batch_pipeline/run_pipeline.py) from the data
root, and tails logs/<TIS>.log for failures. Read-only; stdlib only.
"""

import argparse
import json
import os

STATUS_ORDER = ["failed", "running", "pending", "done"]


def read_json(path, default=None):
    if not os.path.exists(path):
        return default, "missing"
    try:
        with open(path) as f:
            return json.load(f), None
    except (OSError, ValueError) as exc:
        return default, f"unreadable ({exc})"


def log_tail(log_path, n):
    if not os.path.exists(log_path):
        return ["(no log file)"]
    try:
        with open(log_path, errors="replace") as f:
            lines = f.read().splitlines()
    except OSError as exc:
        return [f"(could not read log: {exc})"]
    tail = [ln for ln in lines if ln.strip()][-n:]
    return tail or ["(log is empty)"]


def free_gb(path):
    try:
        st = os.statvfs(path)
    except OSError:
        return None
    return st.f_bavail * st.f_frsize / 2**30


def dir_size_gb(path):
    total = 0
    for dirpath, _dirnames, filenames in os.walk(path):
        for name in filenames:
            try:
                total += os.lstat(os.path.join(dirpath, name)).st_size
            except OSError:
                pass
    return total / 2**30


def collect(root, log_lines, with_sizes=False):
    manifest, merr = read_json(os.path.join(root, "processing_manifest.json"), {})
    state, serr = read_json(os.path.join(root, "pipeline_state.json"), {})
    tissues = (manifest or {}).get("tissues", {}) or {}
    tissue_state = (state or {}).get("tissues", {}) or {}
    master_manifest = (state or {}).get("manifest", {}) or {}

    rows = []
    for tis, info in tissues.items():
        st = tissue_state.get(tis, {})
        status = st.get("status", "pending")
        rows.append({
            "tissue": tis,
            "status": status,
            "tar_gb": round((info.get("tar_bytes") or 0) / 2**30, 1),
            "rounds": [r.get("name") for r in info.get("rounds", [])],
            "uuid": st.get("uuid"),
            "minutes": st.get("minutes"),
            "started": st.get("started"),
            "finished": st.get("finished"),
            "error": st.get("error"),
            "log": os.path.join(root, "logs", f"{tis}.log"),
        })

    # tissues that have state but are not (or no longer) in the manifest
    orphans = [t for t in tissue_state if t not in tissues]

    app_ready = os.path.join(root, "data_app_ready")
    zarrs = []
    if os.path.isdir(app_ready):
        zarrs = sorted(d for d in os.listdir(app_ready)
                       if d.endswith("-spatial-viz.zarr")
                       and os.path.isdir(os.path.join(app_ready, d)))
    live_manifest, _ = read_json(os.path.join(app_ready, "tissue-set-manifest.json"), {})

    active = {t for t, st in tissue_state.items() if st.get("status") == "running"}
    scratch = {}
    for name in ("staging", "merged_tifs"):
        p = os.path.join(root, name)
        if os.path.isdir(p):
            entries = [e for e in os.listdir(p) if not e.startswith(".")]
            scratch[name] = {
                "entries": entries,
                "in_use": [e for e in entries
                           if any(e.startswith(t) for t in active)],
                "size_gb": round(dir_size_gb(p), 1) if with_sizes else None,
            }

    return {
        "data_root": root,
        "processing_manifest_error": merr,
        "pipeline_state_error": serr,
        "counts": {s: sum(1 for r in rows if r["status"] == s) for s in STATUS_ORDER},
        "total_tissues": len(rows),
        "tissues": rows,
        "orphan_state_entries": orphans,
        "app_ready": {
            "path": app_ready,
            "exists": os.path.isdir(app_ready),
            "zarr_dirs": len(zarrs),
            "manifest_entries": len(live_manifest or {}),
            "state_manifest_entries": len(master_manifest),
            "size_gb": round(dir_size_gb(app_ready), 1)
            if (with_sizes and os.path.isdir(app_ready)) else None,
        },
        "scratch": scratch,
        "free_gb": free_gb(root),
        "log_lines": log_lines,
    }


def print_report(r):
    print(f"data root: {r['data_root']}")
    if r["processing_manifest_error"]:
        print(f"  processing_manifest.json: {r['processing_manifest_error']}"
              " - run batch_pipeline/build_manifest.py from the data root (or fix --data-root)")
    if r["pipeline_state_error"] == "missing":
        print("  pipeline_state.json: missing - nothing has been processed yet")
    elif r["pipeline_state_error"]:
        print(f"  pipeline_state.json: {r['pipeline_state_error']}")

    c = r["counts"]
    free = r["free_gb"]
    print(f"\n{r['total_tissues']} tissue(s): {c['done']} done, {c['failed']} failed, "
          f"{c['running']} running, {c['pending']} pending"
          + (f"   |   {free:.0f} GB free" if free is not None else ""))

    running = [t for t in r["tissues"] if t["status"] == "running"]
    if running:
        print("\nRUNNING (or interrupted mid-tissue - re-running is safe):")
        for t in running:
            print(f"  {t['tissue']:<24} started {t['started']}")

    failed = [t for t in r["tissues"] if t["status"] == "failed"]
    if failed:
        print(f"\nFAILED ({len(failed)}):")
        for t in failed:
            print(f"  {t['tissue']:<24} {t['error']}")
            print(f"    {t['log']}")
            for line in log_tail(t["log"], r["log_lines"]):
                print(f"    | {line}")
        names = " ".join(t["tissue"] for t in failed)
        print(f"\n  retry just these:  python <repo>/batch_pipeline/run_pipeline.py "
              f"--tissues {names} --anndata <h5ad>")

    pending = [t for t in r["tissues"] if t["status"] == "pending"]
    if pending:
        total_gb = sum(t["tar_gb"] for t in pending)
        print(f"\nPENDING ({len(pending)}, {total_gb:.0f} GB of tars):")
        for t in pending:
            rounds = ", ".join(t["rounds"]) or "-"
            print(f"  {t['tissue']:<24} {t['tar_gb']:6.1f} GB  rounds: {rounds}")
        if free is not None and total_gb and free < 40 + 2 * max(t["tar_gb"] for t in pending):
            print(f"  WARNING: {free:.0f} GB free; a tissue needs ~40 GB plus twice its "
                  "tar size or it refuses to start")

    done = [t for t in r["tissues"] if t["status"] == "done"]
    if done:
        mins = [t["minutes"] for t in done if isinstance(t["minutes"], (int, float))]
        if mins:
            print(f"\nDONE ({len(done)}): {sum(mins):.0f} min total, "
                  f"{sum(mins) / len(mins):.0f} min average per tissue")
        else:
            print(f"\nDONE ({len(done)})")

    if r["orphan_state_entries"]:
        print(f"\nstate entries not in processing_manifest.json: "
              f"{r['orphan_state_entries']} (manifest rebuilt since they ran?)")

    ar = r["app_ready"]
    print(f"\napp-ready: {ar['path']}")
    if not ar["exists"]:
        print("  does not exist yet")
    else:
        size = f", {ar['size_gb']} GB" if ar["size_gb"] is not None else ""
        print(f"  {ar['zarr_dirs']} zarr dir(s), {ar['manifest_entries']} manifest "
              f"entry(ies){size}")
        if ar["zarr_dirs"] != ar["manifest_entries"]:
            print("  MISMATCH: every zarr needs a manifest entry and vice versa - run "
                  "validate_app_ready.py")

    for name, info in r["scratch"].items():
        size = f", {info['size_gb']} GB" if info["size_gb"] is not None else ""
        if info["entries"]:
            print(f"\n{name}/: {len(info['entries'])} entry(ies){size} "
                  f"{info['entries'][:5]}")
            if info["in_use"]:
                print(f"  in use by a tissue marked running: {info['in_use'][:5]} - "
                      "do not delete while the pipeline is live")
            else:
                print("  left by --keep-staging/--keep-merged or a killed run; safe to delete "
                      "(the pipeline re-extracts what it needs)")

    if r["counts"]["pending"] or r["counts"]["failed"] or r["counts"]["running"]:
        print("\nnext: re-run run_pipeline.py (done tissues are skipped) - never --force "
              "the whole set to redo one tissue")
    elif r["total_tissues"]:
        print("\nnext: validate_app_ready.py on the app-ready directory, then serve or upload")


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data-root", default=os.getcwd(),
                    help="pipeline data root (default: current directory)")
    ap.add_argument("--log-lines", type=int, default=12,
                    help="lines of logs/<TIS>.log to show per failure (default 12)")
    ap.add_argument("--sizes", action="store_true",
                    help="also measure on-disk sizes (walks the tree; slow on TB-scale roots)")
    ap.add_argument("--json", action="store_true", help="machine-readable output")
    args = ap.parse_args()

    root = os.path.abspath(args.data_root)
    if not os.path.isdir(root):
        print(f"{root}: not a directory")
        return 2
    r = collect(root, args.log_lines, with_sizes=args.sizes)
    if args.json:
        print(json.dumps(r, indent=2))
    else:
        print_report(r)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
