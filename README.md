# SpaceLab

[![CI](https://github.com/aifimmunology/spatial-data-explorer/actions/workflows/ci.yml/badge.svg)](https://github.com/aifimmunology/spatial-data-explorer/actions/workflows/ci.yml)
[![PyPI](https://img.shields.io/pypi/v/spacelab-pipeline)](https://pypi.org/project/spacelab-pipeline/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

A high-performance web application for visualizing large-scale, multi-tissue, and multi-modal spatial data, built with React, [deck.gl](https://github.com/visgl/deck.gl), and [Viv](https://github.com/hms-dbmi/viv?tab=readme-ov-file).

See the <a href="https://aifimmunology.github.io/spatial-data-explorer/" target="_blank" rel="noopener noreferrer">documentation</a> for guides on converting data, the manifest, and using the app.
<p align="center">
  <img src="./docs/images/multi-tissue-page.jpg" alt="Multi-tissue page" width="49%" />
  <img src="./docs/images/single-tissue-page.jpg" alt="Single-tissue page" width="49%" />
</p>

## Contents

- [Installation](#installation)
- [Quick start](#quick-start)
- [Developers](#Developers)
  - [Repository layout](#repository-layout)
  - [Local development (hot reload)](#local-development-hot-reload)
  - [Build Docker image](#build-docker-image)
  - [Iframe testing (mimic public-facing app)](#iframe-testing-mimic-public-facing-app)
  - [Testing](#testing)
- [Contributing](#contributing)
- [License and citation](#license-and-citation)
- [Versions](#versions)

## Installation

Spacelab needs Python 3.10+.

```bash
pip install spacelab
```

## Quick start

Point `spacelab` to a directory with data and `tissue-set-manifest.json`, or run it from inside one:

```bash
spacelab /path/to/data
```

The app is served at <http://localhost:3000/> and opens in your browser. Run
`spacelab` in a directory without a manifest to connect to data in cloud storage
(Google Cloud Storage or Amazon S3) from the app instead.

| Option | Default | |
| --- | --- | --- |
| `--port` | `3000` | Port to serve on |
| `--host` | `127.0.0.1` | Interface to bind; `0.0.0.0` exposes it on your network |
| `--no-browser` | off | Don't open a browser tab |

## Prepare a `SpatialData` Zarr

The app can read <a href="https://spatialdata.scverse.org" target="_blank" rel="noopener noreferrer">SpatialData</a> 
Zarr stores without additional processing but this is not recommended as performance will 
be sluggish for even modest tissues. 

To optimize a `SpatialData` Zarr for the app, simply run
```bash
spacelab prep SpatialData.zarr
```

Or for a batch run, point `spacelab` to a directory of multiple `SpatialData` Zarr stores:
```bash
spacelab prep /path/to/many/zarrs
```

This command does four things:
- Adds `thumbnail.png` to `images/`. It is created from `images/morphology_focus` and serves as a 
  lightweight image to display in the gallery page. 
- Adds `shapes.zarr` to `shapes/cell_boundaries`. This is simply another representation of `shapes.parquet`
  that is optimized for this app. 
- Adds `points.zarr` to `points/transcripts`. This is simply another representation of `points.parquet`
  that is optimized for this app.
- Creates `tissue-set-manifest.json` in the same directory as `SpatialData.zarr`. This file serves 
  as the manifest which tells that app what tisssues belong in the gallery view and also allows users 
  to make per-tissue customizations to the app. See the {doc}`manifest` section for more info. 

Note:
`images/morphology_focus` must be a multiscaled pyramidal OME-Zarr. The performance of the app can also 
be significally affected by the chosen tile size. See {doc}`converting-data` for recommendations on 
ensuring the data are in the best format for this app. 

## Developers 

### Repository layout

```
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
└── docs/                # images and docs assets
```

Unit tests are colocated with the code (`src/**/*.test.ts`).

### Local development (hot reload)

For day-to-day development, run the Vite dev server instead of rebuilding the
Docker image on every change. It serves the app with hot module reload **and**
serves your local data directory at the same origin (mirroring `server.js` in
production), so the app loads real data while you edit.

From the repo root (`bun install` first if you haven't already):

```bash
DATA_DIR=/path/to/pipeline_data_app_ready bun run dev
```

The app opens at `http://localhost:3000/` and reloads on save. `DATA_DIR` must
point to a `*_app_ready` directory (the same thing you mount into the container).
If `DATA_DIR` is omitted the app still runs but shows no tissues; with no real
data handy, use the committed synthetic dataset
(`DATA_DIR=tests/fixtures/synthetic-data`, as in [Development setup](#development-setup)).

> The data directory is served by a small dev-only Vite plugin (`serveDataDir`
> in `vite.config.ts`). Production is unaffected — it uses `server.js`. Before
> shipping, still verify with the real Docker build below, since that's what runs
> in production.

### Build Docker image

```bash
docker build -t spatial-app .
```

```bash
docker run -e DATA_DIR=/spatial_data_dir -p 3000:3000 -v /path/to/data/dir:/spatial_data_dir spatial-app
```

The app and data will be running at `http://localhost:3000/`. (To smoke-test
the image without real data, mount the synthetic fixture:
`-v "$PWD/tests/fixtures/synthetic-data:/spatial_data_dir"` — this is what CI does.)

### Iframe testing (mimic public-facing app)
The public-facing app is served in an iframe with a public URL which masks the public URL. To run a local 
environment that mimics this process:
- Run the Bun dev environment as above on localhost:3000
- Serve the iframe html file with `python3 -m http.server 8080`. Open localhost:8080 and navigate to 
  dev/iframe-test.html. This will open the app.

### Testing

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

Or everything the JS side of CI checks in one line:

```bash
bun run lint && bun run typecheck && bun run test
```

The e2e suite and server tests run against the deterministic synthetic dataset
committed at `tests/fixtures/synthetic-data/`. Its on-disk contract is
documented in `tests/fixtures/FIXTURE_CONTRACT.md`, and it can be regenerated
with `uv run --group dev python tests/fixtures/generate_fixture.py`. See
[CONTRIBUTING.md](./CONTRIBUTING.md) for the full testing guide.

## Contributing

Contributions are welcome — see [CONTRIBUTING.md](./CONTRIBUTING.md) for the
development setup, test layers, and PR expectations. Please also read the
[Code of Conduct](./CODE_OF_CONDUCT.md). To report a security issue privately,
see [SECURITY.md](./SECURITY.md).

## License and citation

Released under the [MIT License](./LICENSE). If you use this software in your
research, please cite it — see [CITATION.cff](./CITATION.cff) (or the "Cite
this repository" button on GitHub).

## Versions

See [CHANGELOG.md](./CHANGELOG.md) for the full version history. Versions are
tagged automatically by `.github/workflows/release.yml` when `package.json`
version bumps land on `development`; the app version is shown in the
bottom-left of the viewer.
