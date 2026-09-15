# Spatial Data Explorer

[![CI](https://github.com/aifimmunology/spatial-data-explorer/actions/workflows/ci.yml/badge.svg)](https://github.com/aifimmunology/spatial-data-explorer/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

A React + DeckGL web app for visualizing multi-tissue and multi-modal spatial data. 

<p align="center">
  <img src="./docs/images/multi-tissue-page.png" alt="Multi-tissue page" width="49%" />
  <img src="./docs/images/single-tissue-page.png" alt="Single-tissue page" width="49%" />
</p>

## Quick start

Prerequisites: [Bun](https://bun.sh). (Also [Docker](https://docs.docker.com/get-docker/)
for the production build, and Python + [uv](https://docs.astral.sh/uv/) for the
data-prep pipeline and Python tests.)

```bash
git clone https://github.com/aifimmunology/spatial-data-explorer.git
cd spatial-data-explorer
bun install
DATA_DIR=tests/fixtures/synthetic-data bun run dev
```

That serves the app at `http://localhost:3000/` against the small synthetic
dataset committed in this repo — no real data needed. To view real data,
prepare it with the pipeline below and point `DATA_DIR` at the resulting
`*_app_ready` directory.

## Repository layout

```
spatial-data-explorer/
├── src/                 # the React + deck.gl app (Vite)
├── public/              # static assets bundled into the app
├── index.html           # app entry point
├── server.js            # production Express server (serves dist/ + DATA_DIR)
├── Dockerfile           # production image (typecheck + vite build + server)
├── data/                # Python data-prep scripts (Xenium, Atera, CellDIVE)
├── batch_pipeline/      # tissue conversion + post-Xenium alignment, single or batch
├── tests/               # server tests, e2e suite, Python tests, synthetic fixture
├── dev/                 # internal dev utilities (HISE end-to-end test, iframe harness)
└── docs/                # images and docs assets
```

Unit tests are colocated with the code (`src/**/*.test.ts`).

## Get data

There are currently three supported data types: Xenium, Atera, and CellDIVE. 
Data are prepared with `data/prep_xenium_data.py` for Xenium and Atera data and `data/prep_cell_dive_data.py` for CellDIVE data.
To process a whole tissue set in one go, see [Batch processing pipeline](#batch-processing-pipeline-run_pipelinepy) below.
These will convert the data into the OME-Zarr + cells/transcripts format the app reads and writes a `tissue-set-manifest.json` describing each tissue. Output is written to `spatial-viz-tmp_app_ready/` (paths like `/home/workspace/...` in the examples below refer to the working directory of a HISE IDE, not this repository).

There are two ways to provide input, plus a manifest-only mode.

### Option 1: From a HISE IDE, by UUID (recommended)
Pass one or more `xenium-ranger-output` file UUIDs. The CellCharter, gene panel, and label files are fetched automatically from HISE based on the UUIDs.
```bash
python ./data/prep_xenium_data.py -u <uuid> [<uuid> ...] [-m sample.visitName sample.cohort]
```

### Option 2: From local directories
Point at local Xenium run output directories. This mode requires the supporting files to be supplied explicitly.
```bash
python ./data/prep_xenium_data.py \
  -d /path/to/run1 [/path/to/run2 ...] \
  -t TIS-001 [TIS-002 ...] \
  -a /path/to/combined.h5ad \
  -g /path/to/run1_gene_panel.json [...] \
  -l /path/to/labels.csv=cell_id
```

You can also follow `data/upload_files_deploy_app.ipynb` for uploading prepared outputs and deploying the app.

### Regenerate only the tissue manifest
Rebuild `tissue-set-manifest.json` from an already-processed output directory — no data conversion or other writes:
```bash
python ./data/prep_xenium_data.py --manifest /home/workspace/spatial-viz-tmp_app_ready [-m sample.visitName]
```

### Arguments
| Flag | Description |
| --- | --- |
| `-u`, `--uuids` | HISE file UUIDs of `xenium-ranger-output` runs. Supporting files are fetched automatically. Mutually exclusive with `-d`/`-t`/`-a`/`-l`/`-g`. |
| `-d`, `--dirs` | Local directories containing Xenium run output. Requires `-t`, `-a`, `-l`, and `-g`. |
| `-t`, `--tissue-ids` | Tissue / batch IDs (used as the displayed tissue ID). |
| `-a`, `--anndata` | Path to a single AnnData object (`.h5ad`) containing all tissues. Split into per-tissue objects by the `sample` obs column (one unique sample id per input dir, equal to its tissue ID) and mapped to each `-d`/`-u` input. |
| `-g`, `--gene-panel` | Paths to gene panel JSON files. |
| `-l`, `--cell-labels` | Path to a celltypist/custom labels CSV as `PATH=BARCODE_COL` (e.g. `labels.csv=cell_id`). |
| `-i`, `--ome-tiff-image` | Paths to custom OME-TIFF images (overrides auto-discovery). |
| `-m`, `--metadata` | Column names to expose as filter chips on the tissue selection page (e.g. `sample.visitName`). Resolved from HISE descriptors (`-u` runs) and/or from `--anndata` obs columns. |
| `--cell-levels` | Cell hierarchy level names (e.g. `aifi_l1 aifi_l2 aifi_l3`); must exist in `--cell-labels`. |
| `--skip-tiff-processing` | Skip OME-TIFF → OME-Zarr conversion (use when images are already processed). |
| `--manifest <dir>` | Regenerate only `tissue-set-manifest.json` from a processed directory; no conversion or other writes. |
| `--test` | Run self-tests and exit. |

**Next:** download the prepared `*_app_ready` data locally (and untar if needed).

## Converting a tissue, with aligned post-Xenium imaging (`convert_tissue.py`)

`batch_pipeline/convert_tissue.py` turns a Xenium run plus any number of
post-Xenium images into an app-ready tissue in one command. It needs nothing but a
directory of Xenium output — no `processing_manifest.json`, no batch ledger, no GCS,
no assembled h5ad — and writes the OME-Zarr the app reads directly, with no
intermediate OME-TIFF and no `bioformats2raw` pass.

It absorbs the common input states without being told which one it has:

- **classic Xenium output, or a new-style all-`.zarr.zip` bundle** — the latter
  gets a classic-layout shim (symlinks + a few rebuilt files, under
  `<output>_shims/`) built automatically via `data/make_classic_inputs.py`
- **post-Xenium rounds with or without an alignment matrix** — with a Xenium
  Explorer matrix the round is warped onto the morphology grid; without one it is
  taken to be pre-aligned and resampled as-is
- **one master `.h5ad` for many tissues, a per-tissue `.h5ad`, or none** — a
  combined AnnData is split by its `sample` obs column (sample id == tissue id);
  with no AnnData, labels fall back to the run's own clusterings

The lowest-effort path is discovery — point it at a directory, state your matrix
naming convention, and check what it resolved before letting it run:

```bash
python .../batch_pipeline/convert_tissue.py --discover ~/data/HE_test_data \
    --matrix-pattern '{stem}alignment.csv' -o ~/data/kidney --dry-run
python .../batch_pipeline/convert_tissue.py --discover ~/data/HE_test_data \
    --matrix-pattern '{stem}alignment.csv' -o ~/data/kidney
```

Discovery finds every Xenium run under the directory (deduping shims of the same
run), pairs each `*.ome.tif` outside a run to the run sharing its filename prefix,
and maps `.h5ad` files onto tissues. Alignment matrices are matched only by the
`--matrix-pattern` templates you pass (`{stem}` = the image filename without
`.ome.tif`, `{dir}` = its directory, globs allowed, relative paths resolve next to
the image) — no filename convention is assumed, and an image with no matched matrix
is treated as pre-aligned. The resolved jobs are written to `<output>_jobs.json`;
if it guessed wrong, edit that file and re-run with `--jobs`.

Each post-Xenium round is an OME-TIFF, warped onto the morphology pixel grid and
appended as extra channels. Rounds may be planar multi-channel (e.g. 2-channel
BFMono/DAPI) or interleaved RGB (e.g. H&E) — one output channel per plane. A round
aligned in pieces can carry several matrices, comma-separated; the image is warped
once per matrix and the results composited with a per-pixel maximum.

```bash
# one tissue, with a post-Xenium H&E round
python /path/to/spatial-data-explorer/batch_pipeline/convert_tissue.py \
    --xenium-dir ~/data/Xenium_V1_Human_Kidney_FFPE_Protein_xe_outs \
    --tissue-id Xenium_V1_Human_Kidney_FFPE_Protein \
    --round HE=~/data/he_image.ome.tif=~/data/he_imagealignment.csv \
    --description "Human kidney FFPE protein panel with aligned H&E" \
    -o ~/data/kidney
```

That writes `~/data/kidney_app_ready/` — the directory the app mounts at
`/spatial_data_dir` — containing `<uuid>-spatial-viz.zarr` (image pyramid, cells,
transcripts, thumbnail) and `tissue-set-manifest.json`.

For several tissues, describe them in a JSON file and pass `--jobs`:

```json
[
  {"tissue_id": "TIS10736-002-001",
   "xenium_dir": "staging/TIS10736-002-001",
   "description": "...",
   "anndata": "combined_tissues.h5ad",
   "rounds": [
     {"name": "T1", "tif": "ome_tif/T1.ome.tif",
      "matrices": ["alignment_matix/T1_matrix.csv"]},
     {"name": "T2", "tif": "ome_tif/T2.ome.tif",
      "matrices": ["alignment_matix/T2_upper.csv", "alignment_matix/T2_lower.csv"]},
     {"name": "HE", "tif": "ome_tif/he_prealigned.ome.tif"}
   ]},
  {"tissue_id": "TIS02790-001", "xenium_dir": "staging/TIS02790-001"}
]
```

```bash
python .../convert_tissue.py --jobs jobs.json -o ~/data/cohort --dry-run
python .../convert_tissue.py --jobs jobs.json -o ~/data/cohort
```

Runs are resumable: per-tissue status lives in `<output>_state.json`, finished
tissues are skipped on re-run (`--force` to redo), and each tissue logs to
`<output>_logs/<tissue>.log`. Tissues accumulate in one
`tissue-set-manifest.json` rather than overwriting each other.

Useful flags:

| Flag | Description |
| --- | --- |
| `-o`, `--output` | Output base; tissues land in `<output>_app_ready` (same convention as `prep -o`). |
| `--xenium-dir <dir>` | Single tissue: the Xenium run output directory. |
| `--tissue-id <id>` | Card label (default: the `--xenium-dir` name). |
| `--round NAME=TIF[=MATRIX[,MATRIX2]]` | A post-Xenium round. No matrix means it is already on the morphology grid. Repeatable. |
| `--discover <dir>` | Scan a directory tree for runs, images and a master `.h5ad`, and convert what it finds. |
| `--matrix-pattern <template>` | With `--discover`: where a round's alignment matrix lives (`{stem}`, `{dir}`, globs). Repeatable; no convention is assumed without it. |
| `--invert NAME` | Invert a round so dark brightfield tissue reads bright, which composites over the fluorescence channels. For an RGB round this yields a colour **negative** (H&E nuclei turn green), so leave it off when you want true-colour H&E. Repeatable; also settable per round as `"invert": true`. |
| `--jobs <file>` | JSON list of tissues to convert. |
| `--tissues ID...` | With `--jobs`: only these tissue IDs. |
| `--level <n>` | Morphology pyramid level to build from (0 = full resolution). |
| `--levels <n>` | How many pyramid levels to write (0 = all). |
| `--skip-image` | Cells/transcripts only; leave the image untouched. |
| `--force`, `--dry-run` | Re-run finished tissues / list what would run. |
| `-a`, `-l`, `--cell-levels`, `-m` | Passed through to `prep_xenium_data.py`. |

Channel display metadata is handled for you: the first four morphology channels get
the app's default palette, an RGB round keeps its natural red/green/blue so enabling
all three reads as true colour, and contrast windows are recomputed from the data.
An RGB round's three bands are pinned to one shared window — per-band auto-contrast
would move the neutral white point and oversaturate the tissue.

Note the app shows at most `MAX_ACTIVE_CHANNELS` (6) channels at once, so a
true-colour H&E round leaves room for three markers alongside it.

`merge_post_xenium.py` can also be run on its own, e.g. to write a merged
pyramidal OME-TIFF for `prep_xenium_data.py -i` / `bioformats2raw` instead of a
zarr — pass `--out <name>.ome.tif`. `--out <name>.zarr` selects the direct
OME-Zarr path, which needs no full-size intermediate.

## Batch processing pipeline (`run_pipeline.py`)

`batch_pipeline/run_pipeline.py` orchestrates prep for a whole tissue set (built for
the 41-tissue LN_Aging Xenium run). Per tissue it: untars the Xenium bundle into
`staging/`, merges any post-Xenium imaging rounds onto the morphology OME-TIFF
(`batch_pipeline/merge_post_xenium.py`), runs `data/prep_xenium_data.py`, folds the
result into a master `tissue-set-manifest.json` (enriched with subject metadata
from the batch ledger), then cleans up. It is resumable: per-tissue status lives
in `pipeline_state.json` and finished tissues are skipped on re-run.

All inputs and outputs live in a **data root** directory — by default the
current working directory, or pass `--data-root`. Expected layout:

```
data_root/
├── adata_06112026.h5ad          # combined AnnData; obs['sample'] holds tissue IDs
├── batch-ledger.csv             # tissue ID -> Xenium tar on GCS FUSE + subject metadata 
├── ome_tif/                     # post-Xenium round OME-TIFFs (optional)
├── alignment_matix/             # Xenium Explorer alignment matrices per round (optional)
├── processing_manifest.json     # written by batch_pipeline/build_manifest.py (step 1)
├── pipeline_state.json          # resume state (written by the pipeline)
├── staging/  merged_tifs/  logs/  # scratch + per-tissue logs (managed by the pipeline)
└── data_app_ready/              # final per-tissue zarrs + tissue-set-manifest.json
```

The `batch-ledger.csv` is generated from 
```
descriptors_res = hp.get_file_descriptors(
    query_dict={'fileType': ['xenium-ranger-output'], 'batchID':batchIDs}
)
df = descriptors_res['descriptors']
```

Run it:

```bash
cd /path/to/data_root

# 1. build the per-tissue manifest (joins h5ad samples <-> ledger tars <-> rounds <-> matrices)
#    --additional-imaging / --alignment-matrix are optional; omit them for tissues
#    with no post-Xenium imaging to align.
#    --tif-regex / --ch-regex override the default OME-TIFF filename patterns; a custom
#    --tif-regex must capture the tissue ID (group 1) and round number (group 2) and
#    expose named groups 'variant' and 'copy'.
#    Alignment matrices are scale-checked against the pixel-size ratio between each
#    round's OME-TIFF (PhysicalSizeX, read from the file) and the Xenium morphology
#    image (--xenium-pixel-um, default 0.2125); --matrix-scale-tol sets the allowed
#    relative deviation (default 0.05). Rounds whose OME-TIFF lacks PhysicalSizeX are
#    still emitted, with a warning that the scale check was skipped.
python /path/to/spatial-data-explorer/batch_pipeline/build_manifest.py \
    --anndata adata_06112026.h5ad \
    --ledger batch-ledger.csv \
    --gcs-base /home/workspace/input/2141979726/LN_Aging \
    --additional-imaging ome_tif/ \
    --alignment-matrix alignment_matix/ \
    --output processing_manifest.json

# 2. review what would run, then process everything not yet done
python /path/to/spatial-data-explorer/batch_pipeline/run_pipeline.py --dry-run
python /path/to/spatial-data-explorer/batch_pipeline/run_pipeline.py
```

Useful flags:

| Flag | Description |
| --- | --- |
| `--data-root <dir>` | Data root (default: current directory). |
| `--tissues TIS... ` | Only run the listed tissue IDs. |
| `--dry-run` | List pending tissues (size, rounds) without processing. |
| `--force` | Re-run tissues already marked done. |
| `--keep-staging` | Keep the extracted tar in `staging/` after prep (post-mortems). |
| `--keep-merged` | Keep `merged_tifs/*.ome.tif` after prep. |
| `--merge-level <n>` | Pyramid level for the post-Xenium merge (0 = full resolution). |
| `--invert NAME` | Invert this round in every tissue (brightfield/H&E); per-tissue rounds can also carry `"invert": true`. |

Progress prints to stdout; each tissue also logs to `logs/<TIS>.log`. A failed
tissue is recorded in `pipeline_state.json` and does not stop the rest of the run.

To spot-check alignment of merged post-Xenium rounds:

```bash
python /path/to/spatial-data-explorer/batch_pipeline/qc_alignment.py merged_tifs/<TIS>_merged.ome.tif
```

which prints a DAPI-vs-DAPI Pearson r per round and writes overlay PNGs to
`qc/` in the current directory (run with `--keep-merged` to retain the inputs).

### Customizing the tissue manifest
`tissue-set-manifest.json` is keyed by dataset UUID, one entry per tissue. After
it is generated you can hand-edit any entry to customize how the tissue appears.
All of the fields below are optional — anything missing or malformed falls back
to the default behavior, so a bad edit only affects the one thing it touches.

```jsonc
{
  "<dataset-uuid>": {
    "majorLabel": "Healthy Donor 3",          // primary heading on the tissue card
    "description": "This is my favorite tissue...",
    "nCells": "120k", // this is autogenerated, don't edit. 
    "filterableMetadata": { "species": "Human", "platform": "Xenium", "tissueType": "PBMC" },

    // OPTIONAL — free-form label/value rows shown in the Data info tab, between
    // Platform and Gene Panel Info. Rows appear in the order listed; a row with
    // no "label" is skipped.
    "sampleInfo": [
      { "label": "Tissue source", "value": "Human tonsil" },
      { "label": "Prep",          "value": "FFPE" },
      { "label": "Cohort",        "value": "Cohort A" },
      { "label": "Disease",       "value": "N/A" }
    ],

    // OPTIONAL — per-channel contrast overrides. The prep scripts auto-generate
    // this array; you can edit it later for fine-tuned results without re-running
    // the pipeline. Channels are in order (index 0 = first channel). The app reads
    // contrast from here instead of from the OME-Zarr.
    //   start / end  — default slider position (1st / 99th percentile at prep time)
    //   min   / max  — hard slider bounds (~66 % of the data range at prep time)
    "channels": [
      { "label": "DAPI",    "color": "0000FF", "active": true,  "window": { "min": 0, "max": 13200, "start": 100,  "end": 4000  } },
      { "label": "CD45",    "color": "00FF00", "active": true,  "window": { "min": 0, "max": 9900,  "start": 50,   "end": 3000  } },
      { "label": "panCK",   "color": "FF0000", "active": false, "window": { "min": 0, "max": 8000,  "start": 80,   "end": 2500  } },
      { "label": "CD20",    "color": "FFFF00", "active": false, "window": { "min": 0, "max": 7500,  "start": 60,   "end": 2200  } }
    ],

    // OPTIONAL — allowlist of obs columns to expose in the cell-annotation
    // dropdown (by their obs name). Omit the field to show ALL columns.
    "obsColumnsToKeep": ["label_fine", "zone_consol", "tls_index", "distance_to_tls"],

    // OPTIONAL — custom colors, keyed by obs annotation column (same name the
    // app shows in the cell-annotation dropdown). Each column is an object with
    // a `continuous` flag and a `colors` payload:
    "customColors": {

      // continuous:false → CATEGORICAL. `colors` is { category: [R, G, B] } (0–255).
      // Any category you omit keeps its default palette color. `colors` may be
      // omitted entirely to just use the default palette (see tls_index below).
      "cellType": {
        "continuous": false,
        "colors": {
          "T cell": [150, 150, 150],
          "B cell": [200, 50, 50]
        }
      },

      // continuous:false also FORCES categorical coloring on a numeric column
      // (e.g. an integer ID). Here with no `colors`, so the default palette is used.
      "tls_index": { "continuous": false },

      // continuous:true → CONTINUOUS. `colors` is an ordered list of >= 2
      // [R, G, B] stops (0–255), low → high, smoothed into a linear gradient.
      // Omit the column (or give fewer than 2 valid stops) to fall back to viridis.
      "distance_to_tls": {
        "continuous": true,
        "colors": [[13, 8, 135], [156, 23, 158], [237, 121, 83], [240, 249, 33]]
      }
    }
  }
}
```

Notes:
- `majorLabel` is the generalized card heading (the large text on the card) — set
  it to anything (sample name, condition, donor, etc.), not just a tissue ID.
- `sampleInfo` is an ordered list of `{ "label", "value" }` rows shown in the
  Data info tab (between Platform and Gene Panel Info). Omit it, or leave it empty,
  to show nothing; rows missing a `label` are skipped.
- `channels` overrides the contrast values baked into the OME-Zarr at prep time.
  The app reads `start`/`end` as the default slider position and `min`/`max` as
  the hard slider bounds. Edit these to fine-tune brightness without re-running the
  pipeline; the prep scripts regenerate the array automatically so any manual edits
  will be overwritten if you reprocess. `label` and `color` are informational only
  and do not currently affect rendering.
- `obsColumnsToKeep` restricts the annotation dropdown to the listed obs columns.
  Omit the field entirely to show every available column.
- `customColors` is per-tissue and per-obs-column. Each entry is
  `{ "continuous": <bool>, "colors": <dict | list> }`:
  `continuous:false` → categorical, `colors` is `{ category: [R,G,B] }`;
  `continuous:true` → gradient, `colors` is a list of `[R,G,B]` stops.
  The `continuous` flag also overrides the app's automatic type detection —
  set `continuous:false` to color a numeric column (like an integer ID) as
  discrete categories.
- Custom continuous gradients apply to continuous cell annotations only — the
  gene-expression ("view as counts") overlay and transcript heatmap stay viridis.
- Colors are `[R, G, B]` integers in `0–255`. Malformed values are ignored
  individually and fall back to the default color/scale.

## Local development (hot reload)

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
(`DATA_DIR=tests/fixtures/synthetic-data`, as in the Quick start).

> The data directory is served by a small dev-only Vite plugin (`serveDataDir`
> in `vite.config.ts`). Production is unaffected — it uses `server.js`. Before
> shipping, still verify with the real Docker build below, since that's what runs
> in production.

## Build Docker image  

```bash
docker build -t spatial-app .
```

```bash
docker run -e DATA_DIR=/spatial_data_dir -p 3000:3000 -v /path/to/data/dir:/spatial_data_dir spatial-app
```

The app and data will be running at `http://localhost:3000/`. (To smoke-test
the image without real data, mount the synthetic fixture:
`-v "$PWD/tests/fixtures/synthetic-data:/spatial_data_dir"` — this is what CI does.)

## Iframe testing (mimic public-facing app)
The public-facing app is served in an iframe with a public URL which masks the public URL. To run a local 
environment that mimics this process:
- Run the Bun dev environment as above on localhost:3000
- Serve the iframe html file with `python3 -m http.server 8080`. Open localhost:8080 and navigate to 
  dev/iframe-test.html. This will open the app.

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
