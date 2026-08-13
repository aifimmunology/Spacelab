#!/usr/bin/env bash
#
# NoCode data-contract entrypoint for the Xenium data transformer.
#
#   INPUT_DIR  (inputFileMount)  - Xenium run dirs or .tar/.tar.gz archives,
#                                  plus an optional single combined .h5ad
#   OUTPUT_DIR (outputFileMount) - receives only final app-ready artifacts
#
# Inputs are routed by type: run dirs/archives go to --dirs, a .h5ad goes to
# -a/--anndata (prep_xenium_data.py takes at most one).
#
# Escape hatch: any args passed to the container are forwarded directly to
# prep_xenium_data.py (e.g. `--test`, or a manual `-u ...` run).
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

dirs=()
anndata=""
skipped=()
for entry in "$INPUT_DIR"/*; do
    [ -e "$entry" ] || continue          # skip when the glob matches nothing
    # lowercased for extension matching (tr, not ${x,,}, so this stays bash 3.2-safe)
    case "$(printf '%s' "$entry" | tr '[:upper:]' '[:lower:]')" in
        *.h5ad)
            if [ -n "$anndata" ]; then
                echo "ERROR: more than one .h5ad found in '$INPUT_DIR' ('$anndata' and '$entry'); prep_xenium_data.py accepts a single combined AnnData object." >&2
                exit 1
            fi
            anndata="$entry"
            ;;
        *.tar|*.tar.gz|*.tgz)
            dirs+=("$entry")
            ;;
        *)
            if [ -d "$entry" ]; then
                dirs+=("$entry")
            else
                skipped+=("$entry")
            fi
            ;;
    esac
done

if [ "${#dirs[@]}" -eq 0 ]; then
    echo "ERROR: no Xenium run directories or .tar/.tar.gz/.tgz archives found in '$INPUT_DIR'." >&2
    exit 1
fi

echo ">>>>>>>> processing ${#dirs[@]} run input(s) from $INPUT_DIR"
printf '         --dirs %s\n' "${dirs[@]}"
if [ -n "$anndata" ]; then
    echo "         -a     $anndata"
fi
if [ "${#skipped[@]}" -gt 0 ]; then
    printf '         [skipped, unrecognized type] %s\n' "${skipped[@]}"
fi

# prep_xenium_data.py appends "_app_ready" to the -o path; finished output lands in ${STAGE}_app_ready.
STAGE=/tmp/prep-work/out
rm -rf /tmp/prep-work
mkdir -p "$(dirname "$STAGE")"

args=(-d "${dirs[@]}" -o "$STAGE")
if [ -n "$anndata" ]; then
    args+=(-a "$anndata")
fi

python "$SCRIPT" "${args[@]}"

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
