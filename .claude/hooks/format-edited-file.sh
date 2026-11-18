#!/usr/bin/env bash
# PostToolUse (Edit|Write|MultiEdit): format the file Claude just edited with the
# repo's Biome config, plus its safe lint fixes, so nothing it writes needs a
# formatting pass later. Files Biome doesn't handle, or outside the repo, are left
# alone. Never fails the edit.

f="$(jq -r '.tool_input.file_path // .tool_response.filePath // empty')"
root="${CLAUDE_PROJECT_DIR:-$(pwd)}"

case "$f" in
  "$root"/*) ;;
  *) exit 0 ;;
esac
case "$f" in
  *.js | *.jsx | *.ts | *.tsx | *.json | *.jsonc | *.css) ;;
  *) exit 0 ;;
esac

cd "$root" && bunx biome check --write --no-errors-on-unmatched --files-ignore-unknown=true "$f" >/dev/null 2>&1
exit 0
