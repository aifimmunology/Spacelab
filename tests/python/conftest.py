import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]

# The pipeline code is organized as scripts, not a package — make the script
# directories importable for the tests.
for d in ("data", "batch_pipeline"):
    p = str(REPO_ROOT / d)
    if p not in sys.path:
        sys.path.insert(0, p)
