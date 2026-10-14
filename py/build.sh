#!/usr/bin/env bash
# Build the frontend, bundle it into the Python package, and build the wheel + sdist.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cd "$here/.."
bun install --frozen-lockfile
bun run build
rm -rf "$here/src/spacelab/static"
# Source maps are ~most of dist/ and only useful for debugging.
rsync -a --exclude '*.map' dist/ "$here/src/spacelab/static/"
cp LICENSE "$here/LICENSE"
cp data/prep_spatialdata.py "$here/src/spacelab/prep_spatialdata.py"
cd "$here"
rm -rf dist
uv build
