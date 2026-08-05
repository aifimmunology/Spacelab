#!/usr/bin/env bash
#
# NoCode data-contract entrypoint for the Xenium data transformer.
#
#   INPUT_DIR  (inputFileMount)  - one directory of Xenium output per tissue, or
#                                  .tar/.tar.gz/.tgz archives of them. May also
#                                  contain a hand-edited *.json config, which is
#                                  used as-is instead of generating one.
#   OUTPUT_DIR (outputFileMount) - receives only final app-ready artifacts
#
# Escape hatch: any args passed to the container are forwarded directly to
# prep_xenium_data.py (e.g. `--test`, or a manual `--config ...` run).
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

WORK=/tmp/prep-work
STAGE="$WORK/data"
APP_READY="$STAGE/spatial-data-app-ready"
rm -rf "$WORK"
mkdir -p "$STAGE"

# The script expects tissue data already laid out as one directory per tissue, so
# archives are unpacked here rather than in Python.
supplied_config=""
n_tissues=0
for entry in "$INPUT_DIR"/*; do
    [ -e "$entry" ] || continue          # skip when the glob matches nothing
    name="$(basename "$entry")"

    if [ -d "$entry" ]; then
        ln -s "$entry" "$STAGE/$name"
        n_tissues=$((n_tissues + 1))
        continue
    fi

    # lowercased for extension matching (bash 3.2 has no ${var,,})
    lname="$(printf '%s' "$name" | tr '[:upper:]' '[:lower:]')"

    case "$lname" in
        *.tar.gz|*.tgz|*.tar)
            case "$lname" in
                *.tar.gz) dest="$STAGE/${name%.[tT][aA][rR].[gG][zZ]}"; flag=-xzf ;;
                *.tgz)    dest="$STAGE/${name%.[tT][gG][zZ]}";           flag=-xzf ;;
                *)        dest="$STAGE/${name%.[tT][aA][rR]}";           flag=-xf  ;;
            esac
            echo ">>>>>>>> extracting $name"
            mkdir -p "$dest"
            # Xenium tarballs wrap their output in a single top-level folder;
            # --strip-components=1 drops it so the files sit directly in $dest.
            tar "$flag" "$entry" -C "$dest" --strip-components=1
            n_tissues=$((n_tissues + 1))
            ;;
        *config*.json)
            # Only *config*.json, so a stray gene_panel.json or a leftover
            # tissue-set-manifest.json in the mount isn't mistaken for the config
            # and rejected later with a confusing "missing 'tissues'" error.
            if [ -n "$supplied_config" ]; then
                echo "ERROR: more than one config candidate in '$INPUT_DIR'" >&2
                echo "       ('$(basename "$supplied_config")' and '$name'). Mount exactly one." >&2
                exit 1
            fi
            supplied_config="$entry"
            ;;
        *)
            echo "         ignoring unsupported input '$name'"
            ;;
    esac
done

if [ -n "$supplied_config" ]; then
    echo ">>>>>>>> using supplied config $supplied_config"
    CONFIG="$WORK/config.json"
    python - "$supplied_config" "$CONFIG" "$APP_READY" <<'PY'
import json, sys
src, dest, out = sys.argv[1:4]
with open(src) as f:
    cfg = json.load(f)
# outputPath must land in the staging area we copy to OUTPUT_DIR from
cfg['outputPath'] = out.rstrip('/') + '/'
with open(dest, 'w') as f:
    json.dump(cfg, f, indent=4)
PY
else
    if [ "$n_tissues" -eq 0 ]; then
        echo "ERROR: no tissue directories or archives found in '$INPUT_DIR'." >&2
        exit 1
    fi
    echo ">>>>>>>> generating config for $n_tissues tissue(s)"
    python "$SCRIPT" -d "$STAGE" --generate-config
    CONFIG="$STAGE/xenium-config.json"
fi

python "$SCRIPT" --config "$CONFIG"

if [ ! -d "$APP_READY" ]; then
    echo "ERROR: expected app-ready output at '$APP_READY' was not produced." >&2
    exit 1
fi

mkdir -p "$OUTPUT_DIR"
cp -aL "$APP_READY"/. "$OUTPUT_DIR"/
rm -rf "$WORK"

echo ">>>>>>>> wrote output to $OUTPUT_DIR"
ls -la "$OUTPUT_DIR"
