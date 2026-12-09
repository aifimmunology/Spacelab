# Development

To work on Spacelab itself (the app, the server or the package), you use Bun and Docker instead
of the `spacelab` package.

## Development setup

You need <a href="https://bun.sh" target="_blank">Bun</a>. You also need
<a href="https://docs.docker.com/get-docker/" target="_blank">Docker</a> for the production
build, and Python with <a href="https://docs.astral.sh/uv/" target="_blank">uv</a> for the data
prep scripts, the `spacelab` package and the Python tests.

Install Bun:

```bash
curl -fsSL https://bun.sh/install | bash
```

You may need to restart your terminal after installing, with `exec /bin/zsh` or `exec /bin/bash`.

Clone the repo, generate the small synthetic dataset, and run the app on it:

```bash
git clone https://github.com/aifimmunology/Spacelab.git
cd Spacelab
bun install
bun run fixture        # writes tests/fixtures/synthetic-data/; needs uv
DATA_DIR=tests/fixtures/synthetic-data bun run dev
```

The dataset isn't committed because it is hundreds of zarr files. The scripts in
`tests/fixtures/` generate exactly the same files every time.

The app runs at <http://localhost:3000/>. Run all commands from the repo root.

To build and run the `spacelab` package from your copy of the repo:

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

Unit tests sit next to the code they test (`src/**/*.test.ts`).

## Local development (hot reload)

For everyday work, run the Vite dev server instead of rebuilding the Docker image after every
change. It serves the app with hot reload **and** serves your local data folder from the same
address, the same way `server.js` does in production, so the app loads real data while you edit.

```bash
bun install
DATA_DIR=/path/to/pipeline_data_app_ready bun run dev
```

The app opens at <http://localhost:3000/> and reloads when you save. If you don't have real data,
run `bun run fixture` and use `DATA_DIR=tests/fixtures/synthetic-data`.

:::{note}
The data folder is served by a small Vite plugin that only runs in development (`serveDataDir`
in `vite.config.ts`). Production doesn't use it; it uses `server.js`. Before releasing, still
test with the real Docker build ({doc}`deployment`), since that is what runs in production.
:::

## Testing

Every pull request runs lint, type checks, unit tests, Python tests, and a Docker build with the
Playwright end-to-end (e2e) tests in CI (`.github/workflows/ci.yml`). All of them must pass
before merging. To run them locally:

| Layer | Command |
| --- | --- |
| Lint and format (JS/TS, Biome) | `bun run lint`, or `bun run lint:fix` to fix issues |
| Type check (`tsc` over `src/` and tests) | `bun run typecheck` |
| Unit and server tests (Vitest) | `bun run test`, or `bun run test:coverage` for coverage |
| Python lint (ruff) | `uvx ruff check .` |
| Python pipeline tests (pytest) | `uv run --group dev pytest` |
| E2E (Playwright) | `bun run build && bun run test:e2e`. The first time, run `bunx playwright install chromium`. |

All of the JavaScript checks CI runs, in one line:

```bash
bun run lint && bun run typecheck && bun run test
```

The e2e tests run against a synthetic dataset that is generated into
`tests/fixtures/synthetic-data/` and not committed. It has one tissue for each format the app
reads: "Synthetic Tonsil" in the allen (`*-spatial-viz.zarr`) format, and "Synthetic Spleen" as
a scverse SpatialData store written by the `spatialdata` library. Both have an alternative
segmentation as well as their own outlines. The expected file layout is described in
`tests/fixtures/FIXTURE_CONTRACT.md`. Generate the dataset with `bun run fixture`
(`uv run --group dev python tests/fixtures/generate_fixture.py`, which needs `uv` on your PATH).
It comes out identical every time. The Python tests generate it themselves if it is missing. The
e2e tests stop and tell you to run `bun run fixture`.

`tests/e2e/layers.spec.ts` tries every menu combination of the three data layers on both
tissues:

- image channels (hide, show alone, remove and add)
- cells (segmentation × annotation, View as (Solid / Outline) × Resolution, Points, layer and category
  visibility, opacity)
- transcripts (Points, Paired, Expression and Scores, with the last two on both segmentations)

To run the e2e tests locally:

```bash
bun run fixture
bun run build
bunx playwright test   # first time: bunx playwright install chromium
```

## Building these docs

```bash
uv run --group docs sphinx-build -b html docs docs/_build/html
```

Then open `docs/_build/html/index.html`. To rebuild automatically while you edit, use
`uv run --group docs sphinx-autobuild docs docs/_build/html`.
