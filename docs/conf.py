import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

project = "SpaceLab"
author = "Allen Institute for Immunology"
copyright = "Allen Institute for Immunology"
release = json.loads((ROOT / "package.json").read_text())["version"]
version = release

extensions = ["myst_parser"]
myst_enable_extensions = ["colon_fence"]
myst_heading_anchors = 3

source_suffix = {".md": "markdown"}
exclude_patterns = ["_build"]

html_theme = "furo"
html_title = f"{project} v{release}"
