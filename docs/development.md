# Development

Working on SpaceLab itself (the app, the server, or the package) uses Bun and
Docker rather than the `spacelab` package.

## Development setup

Prerequisites: <a href="https://bun.sh" target="_blank">Bun</a>, plus
<a href="https://docs.docker.com/get-docker/" target="_blank">Docker</a> for the
production build and Python + <a href="https://docs.astral.sh/uv/" target="_blank">uv</a>
for the data-prep pipeline, the `spacelab` package and the Python tests.

Install Bun:

```bash
curl -fsSL https://bun.sh/install | bash
```

Note: You may need to restart your terminal after install with `exec /bin/zsh` or `exec /bin/bash`.

Clone the repo, generate the small synthetic dataset, and run the app on it:

```bash
git clone https://github.com/aifimmunology/spatial-data-explorer.git
cd spatial-data-explorer
bun install
bun run fixture        # writes tests/fixtures/synthetic-data/; needs uv
DATA_DIR=tests/fixtures/synthetic-data bun run dev
```

The dataset isn't committed (it is hundreds of zarr files); the scripts in
`tests/fixtures/` generate it identically every time.

The app is served at <http://localhost:3000/>. All commands are run from the repo root.

To build and run the `spacelab` package from your checkout:

```bash
./py/build.sh                                        # vite build, bundled into py/, then uv build
uv tool install --force py/dist/spacelab-*.whl       # puts `spacelab` on your PATH
```

## Repository layout

```text
spatial-data-explorer/
├── src/                 # the React + deck.gl app (Vite)
├── public/              # static assets bundled into the app
├── index.html           # app entry point
├── server.js            # production Express server (serves dist/ + DATA_DIR)
├── Dockerfile           # production image (typecheck + vite build + server)
├── py/                  # the `spacelab` PyPI package (CLI + server; bundles the built app)
├── scripts/             # repo maintenance scripts (e.g. bundled-icon generation)
├── data/                # Python data-prep scripts (Xenium, Atera, CellDIVE)
├── batch_pipeline/      # tissue conversion + post-Xenium alignment, single or batch
├── tests/               # server tests, e2e suite, Python tests, synthetic fixture
├── dev/                 # dev utilities (iframe harness)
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
handy, run `bun run fixture` and use `DATA_DIR=tests/fixtures/synthetic-data`.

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

The e2e suite runs against a deterministic synthetic dataset generated into
`tests/fixtures/synthetic-data/` (not committed). It holds one tissue per format
the app reads: "Synthetic Tonsil" in the allen (`*-spatial-viz.zarr`) format and
"Synthetic Spleen" as a scverse SpatialData store, written by the real
`spatialdata` library. Both carry a GeoJSON alternative segmentation as well as
their own outlines. Its on-disk contract is documented in
`tests/fixtures/FIXTURE_CONTRACT.md`, and it is generated with `bun run fixture`
(`uv run --group dev python tests/fixtures/generate_fixture.py`; needs `uv` on
your PATH). Generation is byte-for-byte deterministic. The Python contract tests
generate it themselves when it is missing; the e2e suite stops with a pointer to
`bun run fixture`.

`tests/e2e/layers.spec.ts` walks every menu permutation of the three data layers
on both tissues: image markers (hide, isolate, remove/add), cells (segmentation
× annotation, View cells as × Resolution, layer and category visibility,
opacity) and transcripts (Points, Heatmap, Paired, Counts and Scores, the last
two on both segmentations). To run the e2e suite locally:

```bash
bun run fixture
bun run build
bunx playwright test   # first time: bunx playwright install chromium
```

For a large demo, `scripts/generate_mock_geojson_demo.py` writes a 1M-cell
tissue whose default outlines and GeoJSON segmentation hold the same polygons
(see {doc}`manifest`).

## Building these docs

```bash
uv run --group docs sphinx-build -b html docs docs/_build/html
```

Open `docs/_build/html/index.html`. For live reload while editing, use
`uv run --group docs sphinx-autobuild docs docs/_build/html`.
