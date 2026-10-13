# Contributing

Thanks for your interest in improving SpaceLab! This guide
covers the development setup, the test layers, and what is expected in a PR.

## Development setup

Prerequisites: [Bun](https://bun.sh) (JS runtime + package manager),
[Docker](https://docs.docker.com/get-docker/) (production build verification),
and [uv](https://docs.astral.sh/uv/) (Python tooling, only needed for the
data-prep pipeline and Python tests).

```bash
git clone https://github.com/aifimmunology/spatial-data-explorer.git
cd spatial-data-explorer
bun install
```

Run the dev server with hot reload against the synthetic dataset — no real
data needed. Generate it first (it isn't committed; needs
[uv](https://docs.astral.sh/uv/)):

```bash
bun run fixture
DATA_DIR=tests/fixtures/synthetic-data bun run dev
```

(For real data, point `DATA_DIR` at a `*_app_ready` directory produced by the
prep pipeline — see the README.)

## Repository layout

- `src/` — the React + deck.gl app (Vite). `public/`, `index.html` at the root.
- `server.js` — the production Express server (serves `dist/` + `DATA_DIR`).
- `data/`, `batch_pipeline/` — the Python data-prep pipeline.
- `tests/` — High-level tests and fixtures (see below); unit tests are
  colocated with the code (`src/**/*.test.ts`).

## Testing

Each commit runs simple linting, typechecks, and light-weight unit tests. A reviewer agent is also 
called to review the diff (see AGENTS.md). The reviewer agent can be bybassed using `--no-verify` 
when commiting. 

Every PR runs lint, typecheck, unit tests, Python tests, and a Docker build +
e2e suite in CI — all of them must pass. Locally:

| Layer | Command | Notes |
|---|---|---|
| Lint + format (JS/TS) | `bun run lint` (`bun run lint:fix` to autofix) | Biome |
| Typecheck | `bun run typecheck` | `tsc` over `src/` and tests |
| Unit tests | `bun run test` | Vitest; coverage: `bun run test:coverage` |
| Python lint | `uvx ruff check .` | ruff |
| Python tests | `uv run --group dev pytest` | prep-pipeline pure logic + fixture validation |
| E2E | `bun run fixture && bun run build && bun run test:e2e` | Playwright vs `server.js` + synthetic fixture; first time: `bunx playwright install chromium` |
| Production build | see `.claude/skills/build` or the README | Docker image + real serving |

### The synthetic fixture

`tests/fixtures/synthetic-data/` is a small dataset the app can serve directly;
the e2e suite and the CI Docker smoke test use it. It is **generated, not
committed** (it is hundreds of zarr files, and git-ignored): the scripts in
`tests/fixtures/` write it identically every time, and CI generates it on each
run.

```bash
bun run fixture   # = uv run --group dev python tests/fixtures/generate_fixture.py
```

It holds one standard tissue (`generate_fixture.py`) and one scverse SpatialData
tissue (`generate_spatialdata_fixture.py`, run by the first in its own uv
environment), each with an alternative segmentation. Its on-disk contract is
documented in `tests/fixtures/FIXTURE_CONTRACT.md`. If you change what the app
reads from disk, update the contract and the generators together, and keep
`tests/python/test_fixture_generator.py` green (it generates the fixture itself
when it is missing).

The fixture is capped at 10 MB (enforced by a test) — keep it small.

## Pull requests

- Target the `stage` branch.
- Add or update tests for any behavior you change; new pure logic should come
  with unit tests.
- Add a `CHANGELOG.md` bullet under the current `### X.Y.Z` heading for
  user-facing changes (maintainers handle version bumps).
- Keep an eye on scale: tissues can carry 1M+ cells and millions of transcript
  points. `AGENTS.md` documents the performance review checklist we apply.
- **Never bulk-edit React hook dependency arrays** (and never run
  `biome check --write --unsafe`). The dependency arrays in this codebase are
  curated by hand: deck.gl layer memos, once-guarded share-restore effects, and
  intentionally extra or omitted triggers. Biome's `useExhaustiveDependencies`
  rule is disabled in `biome.json` because its unsafe autofix once rewrote them
  wholesale and caused a severe render-loop performance regression.

### Optional: local hooks

The hooks in `.githooks/` are strictly opt-in. Enable them once per clone:

```bash
git config core.hooksPath .githooks
```

Nothing runs on commit. On push, they run lint, typecheck and unit tests (~3s), then an
AI review of the commits being pushed if you have the `claude` CLI installed. A failing
check or a Critical/High finding blocks the push; the review report is written to
`.last-review.md`. Skip the checks with `SPATIAL_CHECKS=0 git push ...`, the review with
`SPATIAL_REVIEW=0 git push ...`, or both with `git push --no-verify`.

See `.githooks/README.md` for details.

## Reporting issues

Use the issue templates to submit a new issue.
