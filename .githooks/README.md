# Shared git hooks

Version-controlled hooks for this repo. Because git config is per-clone, each dev enables them
once after cloning:

```bash
git config core.hooksPath .githooks
```

## run-checks.sh — mandatory lint / typecheck / test gate

`bun run lint && bun run typecheck && bun run test`. Invoked from both commit hooks below;
it is not a hook itself. Takes ~3s.

## prepare-commit-msg — the gate that `--no-verify` cannot skip

Git skips `pre-commit` entirely under `git commit --no-verify`, so no code in that hook can
survive the flag. Git does **not** skip `prepare-commit-msg`, and a non-zero exit there aborts
the commit — so the gate lives here.

Skipped for `merge` and `squash` commits, which don't author new code.

## pre-commit — spatial-data-explorer code review

Blocking review of staged changes under `./`. Runs the independent reviewer
in `./AGENTS.md` via the headless `claude` CLI and **aborts the commit** if it
finds Critical/High issues. Requires the `claude` CLI on `PATH` (skips gracefully if absent).
Report is written to `./.last-review.md`.

It also runs `run-checks.sh` up front, so a lint/type/test failure aborts in seconds instead of
after the slow review. That means the gate runs twice on an ordinary commit (~3s of duplicated
work), which is deliberate — cheaper than coordinating the two hooks through a marker file that
could go stale.

## Bypasses

| Command | Code review | lint/typecheck/test |
| --- | --- | --- |
| `git commit` | runs | runs |
| `SPATIAL_REVIEW=0 git commit` | skipped | runs |
| `git commit --no-verify` | skipped | **runs** |
| `SPATIAL_CHECKS=0 git commit` | runs | skipped |
| `SPATIAL_CHECKS=0 git commit --no-verify` | skipped | skipped |

`SPATIAL_CHECKS=0` is the deliberate escape hatch for genuine emergencies (a broken dependency,
a WIP commit on a scratch branch). It is intentionally more effort to type than `-n`.

Note that *any* client-side hook is bypassable by someone willing to unset `core.hooksPath` or
edit these files. Treat this as a fast feedback loop, not an enforcement boundary — CI is the
only place a check is actually guaranteed to run.
