import argparse
import sys
import threading
import webbrowser
from pathlib import Path

from spacelab import __version__
from spacelab.server import STATIC_DIR, make_server

MANIFEST = "tissue-set-manifest.json"


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        prog="spacelab", description="Serve a converted spatial dataset in the browser."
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
