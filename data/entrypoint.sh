#!/usr/bin/env bash
#
# NoCode data-contract entrypoint for the Xenium data transformer.
#
#   INPUT_DIR  (inputFileMount)  - Xenium run dirs or .tar/.tar.gz archives
#   OUTPUT_DIR (outputFileMount) - receives only final app-ready artifacts
#
# Escape hatch: any args passed to the container are forwarded directly to
# prep_xenium_data.py (e.g. `--test`, or a manual `-d ...` run).
set -euo pipefail

INPUT_DIR="${INPUT_DIR:-/home/workspace/input}"
OUTPUT_DIR="${OUTPUT_DIR:-/home/workspace/output}"
SCRIPT=/app/prep_xenium_data.py

# Manual / test invocations: pass args through unchanged.
if [ "$#" -gt 0 ]; then
    exec python "$SCRIPT" "$@"
fi

if [ ! -d "$INPUT_DIR" ]; then
    echo "ERROR: input mount '$INPUT_DIR' does not exist." >&2
    exit 1
fi

inputs=()
for entry in "$INPUT_DIR"/*; do
    [ -e "$entry" ] || continue          # skip when the glob matches nothing
    inputs+=("$entry")
done

if [ "${#inputs[@]}" -eq 0 ]; then
    echo "ERROR: no input files found in '$INPUT_DIR'." >&2
    exit 1
fi

echo ">>>>>>>> processing ${#inputs[@]} input(s) from $INPUT_DIR"
printf '         %s\n' "${inputs[@]}"

# prep_xenium_data.py appends "_app_ready" to the -o path; finished output lands in ${STAGE}_app_ready.
STAGE=/tmp/prep-work/out
rm -rf /tmp/prep-work
mkdir -p "$(dirname "$STAGE")"

python "$SCRIPT" -d "${inputs[@]}" -o "$STAGE"

APP_READY="${STAGE}_app_ready"
if [ ! -d "$APP_READY" ]; then
    echo "ERROR: expected app-ready output at '$APP_READY' was not produced." >&2
    exit 1
fi

mkdir -p "$OUTPUT_DIR"
cp -a "$APP_READY"/. "$OUTPUT_DIR"/
rm -rf /tmp/prep-work

echo ">>>>>>>> wrote output to $OUTPUT_DIR"
ls -la "$OUTPUT_DIR"
