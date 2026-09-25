# Development

## Repository layout

```text
spatial-data-explorer/
├── src/                 # the React + deck.gl app (Vite)
├── public/              # static assets bundled into the app
├── index.html           # app entry point
├── server.js            # production Express server (serves dist/ + DATA_DIR)
├── Dockerfile           # production image (typecheck + vite build + server)
├── data/                # Python data-prep scripts (Xenium, Atera, CellDIVE)
├── batch_pipeline/      # tissue conversion + post-Xenium alignment, single or batch
├── tests/               # server tests, e2e suite, Python tests, synthetic fixture
├── dev/                 # internal dev utilities (iframe harness)
└── docs/                # this documentation (Sphinx)
```

Unit tests are colocated with the code (`src/**/*.test.ts`).

## Local development (hot reload)

For day-to-day development, run the Vite dev server instead of rebuilding the
Docker image on every change. It serves the app with hot module reload **and**
serves your local data directory at the same origin (mirroring `server.js` in
production), so the app loads real data while you edit.

```bash
bun install
DATA_DIR=/path/to/pipeline_data_app_ready bun run dev
```

The app opens at <http://localhost:3000/> and reloads on save. With no real data
handy, use `DATA_DIR=tests/fixtures/synthetic-data`.

:::{note}
The data directory is served by a small dev-only Vite plugin (`serveDataDir` in
`vite.config.ts`). Production is unaffected — it uses `server.js`. Before
shipping, still verify with the real Docker build ({doc}`deployment`), since
that's what runs in production.
:::

## Testing

Every PR runs lint, typecheck, unit tests, Python tests, and a Docker build +
Playwright e2e suite in CI (`.github/workflows/ci.yml`) — all jobs must pass
before merge. Locally:

| Layer | Command |
| --- | --- |
| Lint + format (JS/TS, Biome) | `bun run lint` — autofix with `bun run lint:fix` |
| Typecheck (`tsc` over `src/` and tests) | `bun run typecheck` |
| Unit + server tests (Vitest) | `bun run test` — coverage with `bun run test:coverage` |
| Python lint (ruff) | `uvx ruff check .` |
| Python pipeline tests (pytest) | `uv run --group dev pytest` |
| E2E (Playwright) | `bun run build && bun run test:e2e` — first time: `bunx playwright install chromium` |

Everything the JS side of CI checks, in one line:

```bash
bun run lint && bun run typecheck && bun run test
```

The e2e suite and server tests run against the deterministic synthetic dataset
committed at `tests/fixtures/synthetic-data/`. Its on-disk contract is
documented in `tests/fixtures/FIXTURE_CONTRACT.md`, and it can be regenerated
with `uv run --group dev python tests/fixtures/generate_fixture.py`.

## Building these docs

```bash
uv run --group docs sphinx-build -b html docs docs/_build/html
```

Open `docs/_build/html/index.html`. For live reload while editing, use
`uv run --group docs sphinx-autobuild docs docs/_build/html`.
