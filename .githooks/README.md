# Shared git hooks

Version-controlled hooks for this repo. Because git config is per-clone, each dev enables them
once after cloning:

```bash
git config core.hooksPath .githooks
```

## pre-commit — spatial-react code review

Blocking review of staged changes under `apps/spatial-react/`. Runs the independent reviewer
in `apps/spatial-react/AGENTS.md` via the headless `claude` CLI and **aborts the commit** if it
finds Critical/High issues. Requires the `claude` CLI on `PATH` (skips gracefully if absent).
Report is written to `apps/spatial-react/.last-review.md`.

Bypass:
- `SPATIAL_REVIEW=0 git commit ...` — skip this review only
- `git commit --no-verify ...` — skip all hooks
