#!/usr/bin/env bash
# Shared gate: lint -> typecheck -> unit tests. Run by prepare-commit-msg and pre-push.
# Lives in its own file so the check list has exactly one definition.
set -euo pipefail

[ "${SPATIAL_CHECKS:-1}" = "0" ] && {
  echo "[spatial-checks] SPATIAL_CHECKS=0 — skipping lint/typecheck/test."
  exit 0
}

cd "$(git rev-parse --show-toplevel)"

# GUI git clients often start from a minimal PATH that misses bun's default
# install dir; add it before deciding bun is missing.
[ -d "$HOME/.bun/bin" ] && PATH="$HOME/.bun/bin:$PATH"

if ! command -v bun >/dev/null 2>&1; then
  echo "[spatial-checks] BLOCKED: bun not found on PATH."
  echo "  These checks are mandatory, so the commit/push is refused rather than skipped."
  echo "  Bypass once with:  SPATIAL_CHECKS=0 git commit ...  (or git push ...)"
  exit 1
fi

echo "[spatial-checks] lint / typecheck / test ..."
if ! bun run lint || ! bun run typecheck || ! bun run test; then
  echo
  echo "[spatial-checks] BLOCKED: lint, typecheck, or tests failed."
  echo "  Fix them, or bypass with:  SPATIAL_CHECKS=0 git commit ...  (or git push ...)"
  exit 1
fi

echo "[spatial-checks] PASS"
