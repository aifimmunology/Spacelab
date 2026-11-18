# Shared git hooks

Version-controlled hooks for this repo. Because git config is per-clone, each dev enables them
once after cloning:

```bash
git config core.hooksPath .githooks
```

## run-checks.sh — lint / typecheck / test gate

`bun run lint && bun run typecheck && bun run test`. Invoked from `pre-push`; it is not a
hook itself. Takes ~3s.

## pre-commit — format staged files

Formats the staged JS/TS/JSON/CSS files with the repo's Biome config (plus its safe lint
fixes) and re-stages them, so an editor's own formatter never reaches a commit. It never
blocks a commit: issues that need a hand are reported, and `pre-push` / CI stop on them. A
file that also has unstaged changes is checked but not rewritten, since re-staging it would
sweep those changes into the commit. Takes about a second, so commit as often as you like.

## pre-push — checks + SpaceLab code review

Runs `run-checks.sh`, then a blocking review of the commits being pushed: the independent
reviewer in `./AGENTS.md`, via the headless `claude` CLI. It **aborts the push** if the checks
fail or the review finds Critical/High issues. The review requires the `claude` CLI on `PATH`
(skips gracefully if absent). Report is written to `./.last-review.md`.

What it reviews, from the refs git passes on stdin:

| Push | Reviewed diff |
| --- | --- |
| Existing remote branch | remote tip → local tip (only the new commits) |
| New remote branch | merge-base with the remote's default branch → local tip |
| Branch deletion, or nothing new | nothing; the push proceeds |

## Bypasses

| Command | lint/typecheck/test | Code review |
| --- | --- | --- |
| `git push` | runs | runs |
| `SPATIAL_REVIEW=0 git push` | runs | skipped |
| `SPATIAL_CHECKS=0 git push` | skipped | runs |
| `git push --no-verify` | skipped | skipped |

Formatting on commit: `SPATIAL_FORMAT=0 git commit ...` or `git commit --no-verify` skips it.

`SPATIAL_CHECKS=0` is the deliberate escape hatch for genuine emergencies (a broken
dependency, a WIP push to a scratch branch).

Note that *any* client-side hook is bypassable by someone willing to unset `core.hooksPath` or
edit these files. Treat this as a fast feedback loop, not an enforcement boundary — CI is the
only place a check is actually guaranteed to run.
