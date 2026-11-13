#!/usr/bin/env bash
# Stop: when Claude finishes a turn with TypeScript changes in the tree, run the
# typecheck (~4s). On errors, block the stop and hand them back so Claude fixes
# them in the same turn.
#
# Skipped when no .ts/.tsx file differs from HEAD (questions, docs, Python), and
# when this stop is already the retry after a failed typecheck, so it can't loop.

input="$(cat)"
[ "$(printf '%s' "$input" | jq -r '.stop_hook_active // false')" = "true" ] && exit 0

cd "${CLAUDE_PROJECT_DIR:-$(pwd)}" || exit 0
[ -n "$(git status --porcelain -- '*.ts' '*.tsx' 2>/dev/null)" ] || exit 0

if out="$(bun run typecheck 2>&1)"; then
  exit 0
fi

jq -n --arg out "$out" '{
  decision: "block",
  reason: ("The typecheck (bun run typecheck) fails. Fix these errors before finishing:\n\n" + ($out | .[-6000:]))
}'
exit 0
