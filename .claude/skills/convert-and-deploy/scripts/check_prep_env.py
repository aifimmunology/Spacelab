#!/usr/bin/env python3
"""Report what this environment can run for spatial-data-explorer data prep.

Answers the one question that decides how conversion should be run: use the
current Python environment, or the data/Dockerfile prep image?

    python3 check_prep_env.py [--json]

Stdlib only, so it runs anywhere (including an interpreter with none of the prep
dependencies installed). Exit 0 if at least one conversion path is available,
1 if none is.
"""

import argparse
import json
import os
import shutil
import subprocess
import sys

# (import name, display name, what breaks without it)
PREP_PACKAGES = [
    ("numpy", "numpy", "everything"),
    ("scipy", "scipy", "sparse cell matrices"),
    ("pandas", "pandas", "obs / labels tables"),
    ("scanpy", "scanpy", "AnnData handling"),
    ("zarr", "zarr", "writing cells/transcripts stores"),
    ("numcodecs", "numcodecs", "zarr compression"),
    ("tifffile", "tifffile", "OME-TIFF reading/writing"),
    ("ome_types", "ome-types", "OME-XML metadata"),
    ("cv2", "opencv-python", "image resizing (omeconvert)"),
    ("imagecodecs", "imagecodecs", "compressed TIFF codecs"),
    ("dask", "dask", "chunked image processing"),
    ("pyarrow", "pyarrow", "transcripts.parquet"),
    ("requests", "requests", "gene panel / HTTP fetches"),
    ("PIL", "Pillow", "thumbnails"),
]
BATCH_PACKAGES = [
    ("h5py", "h5py", "reading h5ad samples in build_manifest.py"),
]
MAX_SUPPORTED_PY = (3, 13)


def module_version(name):
    try:
        mod = __import__(name)
    except Exception as exc:                      # noqa: BLE001 - report, don't raise
        return None, f"{type(exc).__name__}: {exc}"
    ver = getattr(mod, "__version__", None)
    if ver is None:
        try:
            from importlib.metadata import version as _v
            ver = _v(name)
        except Exception:                          # noqa: BLE001
            ver = "unknown"
    return str(ver), None


def check_packages(packages):
    rows = []
    for import_name, display, why in packages:
        ver, err = module_version(import_name)
        rows.append({
            "package": display,
            "import": import_name,
            "version": ver,
            "error": err,
            "needed_for": why,
            "ok": err is None,
        })
    return rows


def check_pins():
    """The pins that are load-bearing rather than cosmetic."""
    out = []

    ver, err = module_version("zarr")
    if err:
        out.append(("zarr 2.x", "fail", "zarr not importable"))
    else:
        major = ver.split(".")[0]
        if major == "2":
            out.append(("zarr 2.x", "ok", f"zarr {ver}"))
        else:
            out.append(("zarr 2.x", "fail",
                        f"zarr {ver} writes v3 stores; the app's readers are v2 only"))

    try:
        from numcodecs.blosc import cbuffer_metainfo, cbuffer_sizes  # noqa: F401
        out.append(("numcodecs.blosc.cbuffer_sizes", "ok", "present"))
    except Exception as exc:                       # noqa: BLE001
        out.append(("numcodecs.blosc.cbuffer_sizes", "fail",
                    f"{exc} - zarr 2.13.6 needs it; pin numcodecs==0.15.1"))

    py = sys.version_info[:2]
    if py > MAX_SUPPORTED_PY:
        out.append(("python <= 3.13", "warn",
                    f"python {py[0]}.{py[1]}: pinned numpy/numcodecs have no wheels, "
                    "pip will try source builds"))
    elif py < (3, 10):
        out.append(("python >= 3.10", "fail", f"python {py[0]}.{py[1]} is too old"))
    else:
        out.append(("python version", "ok", f"python {py[0]}.{py[1]}"))

    return out


def check_bioformats2raw():
    path = shutil.which("bioformats2raw")
    if not path:
        return {"ok": False, "path": None, "version": None,
                "note": "not on PATH; install bioformats2raw=0.9.4 from the 'ome' conda channel"}
    # prep points JNA at <env>/lib, a sibling of the executable's bin/
    env_root = os.path.dirname(os.path.dirname(path))
    lib_dir = os.path.join(env_root, "lib")
    note = None
    if not os.path.isdir(lib_dir):
        note = (f"no lib/ next to {path}; prep sets "
                "-Djna.library.path=<env>/lib and needs the native blosc lib there")
    ver = None
    try:
        res = subprocess.run([path, "--version"], capture_output=True, text=True, timeout=120)
        ver = (res.stdout or res.stderr).strip().splitlines()[0] if (res.stdout or res.stderr) else None
    except Exception as exc:                       # noqa: BLE001
        note = note or f"could not run --version: {exc}"
    return {"ok": note is None, "path": path, "version": ver, "note": note}


def check_docker():
    path = shutil.which("docker")
    if not path:
        return {"ok": False, "note": "docker not on PATH"}
    try:
        res = subprocess.run(["docker", "version", "--format", "{{.Server.Version}}"],
                             capture_output=True, text=True, timeout=20)
    except Exception as exc:                       # noqa: BLE001
        return {"ok": False, "note": f"docker present but not responding: {exc}"}
    if res.returncode != 0:
        return {"ok": False, "note": "docker present but the daemon is not running"}
    return {"ok": True, "note": f"daemon {res.stdout.strip()}"}


def build_report():
    prep = check_packages(PREP_PACKAGES)
    batch = check_packages(BATCH_PACKAGES)
    pins = check_pins()
    bf2raw = check_bioformats2raw()
    docker = check_docker()

    missing_prep = [r["package"] for r in prep if not r["ok"]]
    missing_batch = [r["package"] for r in batch if not r["ok"]]
    pin_failures = [name for name, status, _ in pins if status == "fail"]

    env_ready = not missing_prep and not pin_failures and bf2raw["ok"]
    caps = {
        "xenium_local_current_env": (
            env_ready,
            "ready" if env_ready else
            "; ".join(filter(None, [
                f"missing: {', '.join(missing_prep)}" if missing_prep else "",
                f"pin failures: {', '.join(pin_failures)}" if pin_failures else "",
                bf2raw["note"] if not bf2raw["ok"] else "",
            ])),
        ),
        "celldive_current_env": (
            env_ready,
            "same requirements as Xenium prep" if env_ready else "see above",
        ),
        "batch_pipeline": (
            env_ready and not missing_batch,
            "ready" if env_ready and not missing_batch else
            (f"missing: {', '.join(missing_batch)}" if missing_batch else "prep env not ready"),
        ),
        "docker_prep_image": (
            docker["ok"],
            docker["note"] + (" - Xenium/Atera from local dirs or tars only"
                              if docker["ok"] else ""),
        ),
    }
    return {
        "python": sys.version.split()[0],
        "executable": sys.executable,
        "prep_packages": prep,
        "batch_packages": batch,
        "pins": [{"check": n, "status": s, "detail": d} for n, s, d in pins],
        "bioformats2raw": bf2raw,
        "docker": docker,
        "capabilities": {k: {"available": v[0], "detail": v[1]} for k, v in caps.items()},
        "recommendation": recommend(caps),
    }


def recommend(caps):
    if caps["xenium_local_current_env"][0]:
        return ("current env: run prep_xenium_data.py directly with -d local dirs/tars "
                "and serve the app locally in Docker")
    if caps["docker_prep_image"][0]:
        return ("docker prep image: build with `docker build -t prep-xenium data/` and "
                "convert local dirs/tars. The current Python env cannot run prep")
    return ("no conversion path available: the current env is missing prep "
            "dependencies and Docker is unavailable. Install Docker (easiest) or "
            "build the conda env from references/environments.md")


def mark(ok, warn=False):
    return "[warn]" if warn else ("[ok]  " if ok else "[FAIL]")


def print_report(r):
    print(f"python {r['python']}  ({r['executable']})")

    print("\nprep packages")
    for row in r["prep_packages"]:
        detail = row["version"] if row["ok"] else f"{row['error']}  (needed for {row['needed_for']})"
        print(f"  {mark(row['ok'])} {row['package']:<16} {detail}")

    print("\nbatch pipeline extras")
    for row in r["batch_packages"]:
        detail = row["version"] if row["ok"] else f"{row['error']}  (needed for {row['needed_for']})"
        print(f"  {mark(row['ok'])} {row['package']:<16} {detail}")

    print("\nload-bearing pins")
    for row in r["pins"]:
        print(f"  {mark(row['status'] == 'ok', row['status'] == 'warn')} "
              f"{row['check']:<32} {row['detail']}")

    print("\nexternal tools")
    bf = r["bioformats2raw"]
    print(f"  {mark(bf['ok'])} bioformats2raw    "
          f"{bf['path'] or 'not found'}{'  ' + bf['version'] if bf['version'] else ''}")
    if bf["note"]:
        print(f"         {bf['note']}")
    dk = r["docker"]
    print(f"  {mark(dk['ok'])} docker            {dk['note']}")

    print("\ncapabilities")
    for name, cap in r["capabilities"].items():
        print(f"  {mark(cap['available'])} {name:<30} {cap['detail']}")

    print(f"\nrecommendation: {r['recommendation']}")


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--json", action="store_true", help="machine-readable output")
    args = ap.parse_args()

    r = build_report()
    if args.json:
        print(json.dumps(r, indent=2))
    else:
        print_report(r)

    usable = (r["capabilities"]["xenium_local_current_env"]["available"]
              or r["capabilities"]["docker_prep_image"]["available"])
    return 0 if usable else 1


if __name__ == "__main__":
    raise SystemExit(main())
