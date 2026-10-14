import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

project = "Spacelab"
author = "Allen Institute for Immunology"
copyright = "Allen Institute for Immunology"
release = json.loads((ROOT / "package.json").read_text())["version"]
version = release

extensions = ["myst_parser", "sphinx_copybutton"]
myst_enable_extensions = ["colon_fence", "substitution"]
myst_substitutions = {
    "badges": (
        f"![version](https://img.shields.io/badge/version-v{release}-blue) "
        "[![CI](https://github.com/aifimmunology/spatial-data-explorer/actions/workflows/ci.yml/badge.svg)]"
        "(https://github.com/aifimmunology/spatial-data-explorer/actions/workflows/ci.yml) "
        "[![PyPI](https://img.shields.io/pypi/v/spacelab-pipeline)](https://pypi.org/project/spacelab-pipeline/)"
    ),
}
myst_heading_anchors = 3

source_suffix = {".md": "markdown"}
exclude_patterns = ["_build"]

html_theme = "furo"
html_title = f"{project}"

templates_path = ["_templates"]
html_theme_options = {
    "top_of_page_buttons": ["edit"],
}

copybutton_prompt_text = r">>> |\.\.\. |\$ "
copybutton_prompt_is_regexp = True
