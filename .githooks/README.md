# Shared git hooks

Version-controlled hooks for this repo. Because git config is per-clone, each dev enables them
once after cloning:

```bash
git config core.hooksPath .githooks
```

## run-checks.sh — mandatory lint / typecheck / test gate

`bun run lint && bun run typecheck && bun run test`. Invoked from `prepare-commit-msg` and
`pre-push`; it is not a hook itself. Takes ~3s.

## prepare-commit-msg — the commit gate that `--no-verify` cannot skip

Runs `run-checks.sh` on every commit. Git skips `pre-commit` entirely under
`git commit --no-verify`, but it still runs `prepare-commit-msg`, and a non-zero exit there
aborts the commit — so the gate lives here.

Skipped for `merge` and `squash` commits, which don't author new code.

## pre-push — SpaceLab code review

Runs `run-checks.sh`, then a blocking review of the commits being pushed: the independent
reviewer in `./AGENTS.md`, via the headless `claude` CLI. It **aborts the push** if it finds
Critical/High issues. Requires the `claude` CLI on `PATH` (skips gracefully if absent).
Report is written to `./.last-review.md`.

What it reviews, from the refs git passes on stdin:

| Push | Reviewed diff |
| --- | --- |
| Existing remote branch | remote tip → local tip (only the new commits) |
| New remote branch | merge-base with the remote's default branch → local tip |
| Branch deletion, or nothing new | nothing; the push proceeds |

## Bypasses

| Command | lint/typecheck/test | Code review |
| --- | --- | --- |
| `git commit` | runs | — |
| `SPATIAL_CHECKS=0 git commit` | skipped | — |
| `git push` | runs | runs |
| `SPATIAL_REVIEW=0 git push` | runs | skipped |
| `SPATIAL_CHECKS=0 git push` | skipped | runs |
| `git push --no-verify` | skipped | skipped |

`SPATIAL_CHECKS=0` is the deliberate escape hatch for genuine emergencies (a broken dependency,
a WIP commit on a scratch branch). `git commit --no-verify` does **not** skip the commit
checks, since they run from `prepare-commit-msg`.

Note that *any* client-side hook is bypassable by someone willing to unset `core.hooksPath` or
edit these files. Treat this as a fast feedback loop, not an enforcement boundary — CI is the
only place a check is actually guaranteed to run.
