#!/usr/bin/env bash
#
# NoCode data-contract entrypoint for the Xenium data transformer.
#
# The data contract fixes three things for this container:
#   INPUT_DIR  (inputFileMount)  - where input files are dropped for us to read
#   OUTPUT_DIR (outputFileMount)  - where we must place ALL output files, and
#                                   nothing else (the harvester pulls everything
#                                   found here into storage)
#   this script (entrypoint)      - the only command run; it must work for any
#                                   collection of input files with no per-run args
#
# It reads every entry in INPUT_DIR (each a Xenium run directory or a .tar/.tar.gz
# archive of one), runs prep_xenium_data.py against all of them, and copies the
# resulting app-ready artifacts into OUTPUT_DIR. Staging happens outside the
# output mount so OUTPUT_DIR only ever receives final output files.
#
# Escape hatch: if any arguments are passed to the container, they are forwarded
# straight to prep_xenium_data.py instead (e.g. `--test`, or a manual `-u ...`
# run), bypassing the input/output-mount flow.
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

# Collect every top-level entry in the input mount (run dirs and/or archives).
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

# Stage outside the output mount. prep_xenium_data.py writes app-ready artifacts
# to "<-o>_app_ready", so the finished output lands in ${STAGE}_app_ready.
STAGE=/tmp/prep-work/out
rm -rf /tmp/prep-work
mkdir -p "$(dirname "$STAGE")"

python "$SCRIPT" -d "${inputs[@]}" -o "$STAGE"

APP_READY="${STAGE}_app_ready"
if [ ! -d "$APP_READY" ]; then
    echo "ERROR: expected app-ready output at '$APP_READY' was not produced." >&2
    exit 1
fi

# Publish only the final artifacts into the output mount.
mkdir -p "$OUTPUT_DIR"
cp -a "$APP_READY"/. "$OUTPUT_DIR"/
rm -rf /tmp/prep-work

echo ">>>>>>>> wrote output to $OUTPUT_DIR"
ls -la "$OUTPUT_DIR"
