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
        # Raw <img> with a shared vertical-align: markdown images sit on the text
        # baseline and the linked/unlinked mix leaves them visibly misaligned.
        # The live CI badge only renders for signed-out viewers once the repo is public.
        f'<img alt="version" style="vertical-align:middle" src="https://img.shields.io/badge/version-v{release}-blue"> '
        '<a href="https://github.com/aifimmunology/Spacelab/actions/workflows/ci.yml">'
        '<img alt="CI" style="vertical-align:middle" src="https://github.com/aifimmunology/Spacelab/actions/workflows/ci.yml/badge.svg"></a> '
        '<a href="https://pypi.org/project/spacelab/">'
        # ?cb=<release>: shields caches the badge for 6h, so a fresh release would
        # show the previous version until it expires; a new URL per release skips that.
        f'<img alt="PyPI" style="vertical-align:middle" src="https://img.shields.io/pypi/v/spacelab?cb={release}"></a>'
    ),
}
myst_heading_anchors = 3

source_suffix = {".md": "markdown"}
exclude_patterns = ["_build"]

html_theme = "furo"
html_title = f"{project}"

templates_path = ["_templates"]
html_static_path = ["_static"]
html_css_files = ["custom.css"]
html_theme_options = {
    "top_of_page_buttons": ["edit"],
}

copybutton_prompt_text = r">>> |\.\.\. |\$ "
copybutton_prompt_is_regexp = True
