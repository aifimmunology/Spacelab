# Contributing

Thanks for your interest in improving the Spatial Data Explorer! This guide
covers the development setup, the test layers, and what we expect in a PR.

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

Run the dev server with hot reload against the committed synthetic dataset —
no real data needed:

```bash
DATA_DIR=tests/fixtures/synthetic-data bun run dev
```

(For real data, point `DATA_DIR` at a `*_app_ready` directory produced by the
prep pipeline — see the README.)

## Repository layout

- `src/` — the React + deck.gl app (Vite). `public/`, `index.html` at the root.
- `server.js` — the production Express server (serves `dist/` + `DATA_DIR`).
- `data/`, `batch_pipeline/` — the Python data-prep pipeline.
- `tests/` — cross-cutting tests and fixtures (see below); unit tests are
  colocated with the code (`src/**/*.test.ts`).

## Testing

Every PR runs lint, typecheck, unit tests, Python tests, and a Docker build +
e2e suite in CI — all of them must pass. Locally:

| Layer | Command | Notes |
|---|---|---|
| Lint + format (JS/TS) | `bun run lint` (`bun run lint:fix` to autofix) | Biome |
| Typecheck | `bun run typecheck` | `tsc` over `src/` and tests |
| Unit tests | `bun run test` | Vitest; coverage: `bun run test:coverage` |
| Python lint | `uvx ruff check .` | ruff |
| Python tests | `uv run --group dev pytest` | prep-pipeline pure logic + fixture validation |
| E2E | `bun run build && bun run test:e2e` | Playwright vs `server.js` + synthetic fixture; first time: `bunx playwright install chromium` |
| Production build | see `.claude/skills/build` or the README | Docker image + real serving |

### The synthetic fixture

`tests/fixtures/synthetic-data/` is a small committed dataset the app can serve
directly; the server tests, e2e suite, and the CI Docker smoke test all use it.
Its on-disk contract is documented in `tests/fixtures/FIXTURE_CONTRACT.md`. If
you change what the app reads from disk, update the contract, regenerate the
fixture, and keep `tests/python/test_fixture_generator.py` green:

```bash
uv run --group dev python tests/fixtures/generate_fixture.py
```

The fixture is capped at 10 MB (enforced by a test) — keep it small.

### The cell-ID contract

The Xenium cell-ID encoding is implemented twice — `src/utils/functions.ts`
(app) and `data/xenium_utils.py` (pipeline) — and locked together by the shared
vectors in `tests/fixtures/cell_id_vectors.json`, exercised from both vitest
and pytest. If you touch the encoding, both sides and the vectors must move
together.

## Pull requests

- Target the `development` branch.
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

### Optional: local review hook

`.githooks/pre-commit` runs an AI review of staged diffs if you have the
`claude` CLI installed. It is strictly opt-in:

```bash
git config core.hooksPath .githooks
```

Skip it any time with `SPATIAL_REVIEW=0 git commit ...` or `--no-verify`.

## Reporting issues

Use the issue templates. For suspected security problems, see `SECURITY.md`
instead of opening a public issue.
