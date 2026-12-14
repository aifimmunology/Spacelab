import argparse
import os
import shutil
import subprocess
import sys
import threading
import webbrowser
from pathlib import Path

from spacelab import __version__
from spacelab.server import STATIC_DIR, make_server

PREP_SCRIPT = Path(__file__).parent / "prep_spatialdata.py"

MANIFEST = "tissue-set-manifest.json"


def prep(args: list[str]) -> None:
    if not PREP_SCRIPT.is_file():
        sys.exit(f"error: prep script not bundled at {PREP_SCRIPT} (broken install?)")
    # uv resolves the script's inline dependencies (zarr 3, shapely, ...) on the fly.
    uv = shutil.which("uv")
    if uv:
        cmd = [uv, "run", "--script", str(PREP_SCRIPT), *args]
    else:
        # A plain pip install has none of the script's deps; say so instead of a bare ImportError.
        try:
            import numcodecs, numpy, PIL, pyarrow, shapely, zarr  # noqa: F401, E401
        except ImportError as e:
            sys.exit(f"error: `spacelab prep` needs the prep extra ({e.name} is missing): "
                     "pip install 'spacelab[prep]' (Python 3.11+), or install uv")
        cmd = [sys.executable, str(PREP_SCRIPT), *args]
    try:
        sys.exit(subprocess.call(cmd))
    except KeyboardInterrupt:
        sys.exit(130)


def hlod(args: list[str]) -> None:
    try:
        import numpy, pyarrow, zarr  # noqa: F401, E401
    except ImportError:
        # Same trick as prep: let uv supply the hlod extra's dependencies.
        uv = shutil.which("uv")
        if not uv:
            sys.exit("error: `spacelab hlod` needs the hlod extra: pip install 'spacelab[hlod]'")
        env = {**os.environ, "PYTHONPATH": str(Path(__file__).parent.parent)}
        cmd = [uv, "run", "--no-project", "--with", "numpy>=1.26", "--with", "pyarrow>=14",
               "--with", "zarr>=3.1", "python", "-m", "spacelab.hlod", *args]
        try:
            sys.exit(subprocess.call(cmd, env=env))
        except KeyboardInterrupt:
            sys.exit(130)
    from spacelab.hlod.cli import main as hlod_main

    sys.exit(hlod_main(args))


def main(argv: list[str] | None = None) -> None:
    argv = sys.argv[1:] if argv is None else argv
    # Handled before argparse: the serve command's optional positional would swallow "prep".
    if argv and argv[0] == "prep":
        prep(argv[1:])
        return
    if argv and argv[0] == "hlod":
        hlod(argv[1:])
        return
    parser = argparse.ArgumentParser(
        prog="spacelab",
        description="Serve a converted spatial dataset in the browser. "
        "Run `spacelab prep --help` to add fast-loading sidecars to a directory of "
        "SpatialData stores, "
        "or `spacelab hlod --help` for the transcript LOD store.",
    )
    parser.add_argument(
        "data_dir", nargs="?", default=".", help="*_app_ready directory (default: cwd)"
    )
    parser.add_argument("--port", type=int, default=3000)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--no-browser", action="store_true", help="don't open a browser tab")
    parser.add_argument("--version", action="version", version=f"spacelab {__version__}")
    args = parser.parse_args(argv)

    data_dir = Path(args.data_dir).expanduser().resolve()
    # Without a manifest the app 404s on it and falls back to its connect-a-bucket page.
    has_manifest = (data_dir / MANIFEST).is_file()
    if not has_manifest:
        print(f"No {MANIFEST} found in {data_dir}, so defaulting to cloud connect for data.")
    if not (STATIC_DIR / "index.html").is_file():
        sys.exit(f"error: frontend not bundled at {STATIC_DIR} (broken install?)")

    try:
        server = make_server(str(data_dir), args.host, args.port)
    except OSError as e:
        sys.exit(f"error: cannot bind {args.host}:{args.port} ({e}); try --port")

    url = f"http://{'localhost' if args.host in ('127.0.0.1', '0.0.0.0') else args.host}:{args.port}"
    target = f"{data_dir} " if has_manifest else ""
    print(f"🚀 spacelab v{__version__} launching {target}on {url} (Ctrl+C to stop)", flush=True)
    if not args.no_browser:
        threading.Timer(0.5, webbrowser.open, [url]).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")
    finally:
        server.server_close()
