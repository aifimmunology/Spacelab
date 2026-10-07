# SpaceLab

[![CI](https://github.com/aifimmunology/spatial-data-explorer/actions/workflows/ci.yml/badge.svg)](https://github.com/aifimmunology/spatial-data-explorer/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

A high-performance web application for visualizing large-scale, multi-tissue, and multi-modal spatial data, built with React, [deck.gl](https://github.com/visgl/deck.gl), and [Viv](https://github.com/hms-dbmi/viv?tab=readme-ov-file).
<p align="center">
  <img src="./docs/images/multi-tissue-page.jpg" alt="Multi-tissue page" width="49%" />
  <img src="./docs/images/single-tissue-page.jpg" alt="Single-tissue page" width="49%" />
</p>

## Contents

- [Installation](#installation)
- [Quick start](#quick-start)
- [Prepare data](#prepare-data)
  - [Regenerate only the tissue manifest](#regenerate-only-the-tissue-manifest)
  - [SpatialData stores (no conversion)](#spatialdata-stores-no-conversion)
- [Converting data](#converting-data-convert_tissuepy---jobs)
  - [Config keys](#config-keys)
  - [Input states it absorbs](#input-states-it-absorbs)
  - [Command-line flags](#command-line-flags)
  - [Running the conversion in Docker](#running-the-conversion-in-docker)
  - [Customizing the tissue manifest](#customizing-the-tissue-manifest)
- [Developers](#developers)
  - [Development setup](#development-setup)
  - [Repository layout](#repository-layout)
  - [Local development (hot reload)](#local-development-hot-reload)
  - [Build Docker image](#build-docker-image)
  - [Iframe testing (mimic public-facing app)](#iframe-testing-mimic-public-facing-app)
  - [Testing](#testing)
- [Contributing](#contributing)
- [License and citation](#license-and-citation)
- [Versions](#versions)


## Installation

SpaceLab needs Python 3.10+.

```bash
pip install spacelab
```

## Quick start

Simply run `spacelab` in your terminal and connect to cloud storage in the app. 

You can also run `spacelab` in a directory containing local data and `tissue-set-manifest.json`.

Or, provide the path to the directory containing the data and manifest file:

```bash
spacelab /path/to/data_app_ready
```

Any of these options will run the app at `http://localhost:3000/` (default) or the provided `--port` and opens it in your browser. 
Options: `--port`, `--host`, `--no-browser`; see `spacelab --help`.


Quick data conversion with Docker (see [Prepare data](#prepare-data) for detailed instructions)
```bash
docker build -t convert-tissue -f batch_pipeline/Dockerfile .
```

Mount the directory containing your config (and the data it references) to
`/data`, then pass `--jobs` and `-o` with paths relative to that mount:

```bash
docker run --rm \
  -v /path/to/input/data:/data \
  convert-tissue \
  --jobs /data/convert_config.json -o /data/output
```

Run the app with the converted data
```bash
spacelab /path/to/output
```


## Prepare data

**Xenium and Atera data are converted with `batch_pipeline/convert_tissue.py`**. 
For a single tissue or a whole set; see [Converting data](#converting-data-convert_tissuepy---jobs)
below. 

**CellDIVE data** uses `data/prep_cell_dive_data.py`.

Conversion writes the OME-Zarr + cells/transcripts format the app reads, plus a
`tissue-set-manifest.json` describing each tissue, into `<output>_app_ready/`.

### Regenerate only the tissue manifest
Rebuild `tissue-set-manifest.json` from an already-processed output directory — no
data conversion or other writes:
```bash
python ./data/prep_xenium_data.py --manifest /path/to/spatial-viz-tmp_app_ready
```

### SpatialData stores (no conversion)
A [SpatialData](https://spatialdata.scverse.org) store (e.g. written by
`spatialdata_io.xenium`) can be served as-is: name it `<uuid>-spatial-viz.zarr`,
put it in the data directory, and mark its manifest entry:

```jsonc
"<uuid>": {
  "dataSourceType": "spatialData",       // absent = the converted format above
  "majorLabel": "TIS08729-001",
  // OPTIONAL — which element of each kind to read, when a store has several
  // (default: the first in sorted order, e.g. cell_boundaries).
  "spatialDataElements": { "image": "morphology_focus", "shapes": "cell_boundaries",
                           "points": "transcripts", "table": "table" }
}
```

The app reads the image, cell outlines (GeoParquet), the AnnData table (`obs`
annotations, `X` expression), and the transcript points (Parquet) directly; see
`tests/fixtures/FIXTURE_CONTRACT.md` for exactly what it expects.

**Prep (recommended):** one command adds fast-loading sidecars next to the
SpatialData files, in the converted format's layouts, and leaves the SpatialData
files themselves untouched:

```bash
spacelab prep /data/<uuid>-spatial-viz.zarr
# or, from a checkout: uv run data/prep_spatialdata.py /data/<uuid>-spatial-viz.zarr
```

`spacelab prep` runs the bundled script through `uv run --script` when `uv` is on
`PATH`, which installs its dependencies (zarr 3, shapely, pyarrow, …) on the fly;
without `uv` it uses the current Python, which must already have them. It takes
the same `--image`, `--shapes`, `--points`, `--table` flags; see `spacelab prep --help`.

1. Checks `images/morphology_focus` is a multiscale pyramid that Viv can read; exits
   with an error (writing nothing) if not. Pass `--image` for another element.
   It also warns (without changing anything) when level-0 chunks are larger than
   1024×1024 — see **Image chunk size** below.
2. Writes the landing-page card to `images/thumbnail.png`.
3. Writes `shapes/<shapes>/shapes.zarr` (`uns/polygon_vertices`, `polygon_offset`,
   in table order), so outlines load as one array instead of decoding WKB.
4. Writes `points/<points>/points.zarr` (`positions/<i>`, `q_scores/<i>`,
   `density/gene`), so a gene loads only its own points.
5. Checks `tables/<table>/X` is dense or CSC. A CSR `X` is only reported: the app
   doesn't read CSR, so Counts/Scores stay unavailable until `X` is rewritten
   (e.g. `adata.X = adata.X.tocsc()`).

Pass `--shapes`/`--points`/`--table` if the manifest's `spatialDataElements` picks
non-default elements. Without the sidecars the store still loads, more slowly:
- **Transcripts** are one unsorted table, so the first load of a gene scans every
  point (~3 s for 24M transcripts locally); later threshold/point-cap changes
  re-sample from memory. The "Paired" density grid is computed from the points.
- The card shows "No preview".

Either way, **image contrast** defaults are computed from the smallest pyramid
level (the same p1/p99 rule prep uses) unless the manifest's `channels` set them.

**Image chunk size:** keep image chunks at **1024×1024 px or smaller** in y/x
(the converted format uses 1024). viv takes its tile size from the level-0
chunks, so larger chunks mean larger tiles: `spatialdata_io.xenium` writes
4096×4096, and each such tile is 4096² × 2 bytes × 4 channels ≈ 128 MB in RAM,
plus as much again on the GPU, versus ≈ 8 MB for a 1024 tile. Such an image
still renders, but zooming and panning are slow and memory use runs to several
GB. The viewer shows a warning when it opens one. To fix it, rechunk the image
to 1024×1024 or smaller before serving it.
- The server must honour HTTP `Range` requests (the app's `server.js` does;
  `python -m http.server` does not).

**Next:** download the prepared `*_app_ready` data locally (and untar if needed).

## Converting data (`convert_tissue.py --jobs`)

`batch_pipeline/convert_tissue.py` turns Xenium runs, plus any number of
post-Xenium images, into app-ready tissues. **One config JSON describes
everything and `--jobs` is the only way in** — every input is named explicitly,
so a conversion is reproducible from that file alone and nothing is inferred
from filenames.

This example exercises every key the config accepts. Only `tissues`, and each
tissue's `tissue_id` and `xenium_dir`, are **required** — everything else is
optional. The `description` fields double as annotations here; they are real config
values, so this block is valid JSON you can copy and cut down.

```json
{
  "anndata": "combined_tissues.h5ad",
  "cell_labels": "labels/cohort_labels.csv=cell_id",
  "cell_levels": ["label_L1", "label_L2", "label_L3"],
  "description": "LN aging cohort",
  "tissues": [
    {
      "tissue_id": "TIS02790-001",
      "xenium_dir": "staging/TIS02790-001"
    },
    {
      "tissue_id": "TIS10736-002-001",
      "xenium_dir": "staging/TIS10736-002-001",
      "description": "overrides the shared description for this card only",
      "rounds": [
        {
          "name": "T1",
          "tif": "ome_tif/TIS10736_T1.ome.tif",
          "matrices": ["alignment/TIS10736_T1_imagealignment.csv"]
        },
        {
          "name": "T2",
          "tif": "ome_tif/TIS10736_T2.ome.tif",
          "matrices": [
            "alignment/TIS10736_T2_upper.csv",
            "alignment/TIS10736_T2_lower.csv"
          ]
        },
        {
          "name": "BF",
          "tif": "ome_tif/TIS10736_brightfield.ome.tif",
          "matrix": "alignment/TIS10736_BF_imagealignment.csv",
          "invert": true
        },
        {
          "name": "HE",
          "tif": "ome_tif/TIS10736_he_prealigned.ome.tif"
        }
      ]
    },
    {
      "tissue_id": "Xenium_V1_Human_Kidney_FFPE_Protein",
      "xenium_dir": "kidney/Xenium_V1_Human_Kidney_FFPE_Protein_outs",
      "description": "not part of the cohort h5ad, so it opts out with null",
      "anndata": null,
      "cell_labels": "labels/kidney_only.csv=cell_id",
      "cell_levels": ["celltype_coarse", "celltype_fine"]
    }
  ]
}
```

Reading that example key by key:

- **`TIS02790-001`** is the minimum viable tissue — two keys, and it inherits the
  cohort `anndata`, `cell_labels`, `cell_levels` and `description`.
- **`TIS10736-002-001`** overrides just `description`, and shows all four round
  shapes: `T1` warped by one matrix, `T2` aligned in two pieces, `BF` a brightfield
  round using the singular `matrix` alias with `invert`, and `HE` already on the
  morphology grid so it carries no matrix at all.
- **`Xenium_V1_Human_Kidney_FFPE_Protein`** overrides every shared key, including
  `"anndata": null` to opt out of the cohort object entirely — the only way to
  exclude one tissue from a top-level default.

A bare JSON array of tissues is also accepted when there are no shared defaults:

```json
[
  {"tissue_id": "TIS02790-001", "xenium_dir": "staging/TIS02790-001"},
  {"tissue_id": "TIS09321-003", "xenium_dir": "staging/TIS09321-003"}
]
```

```bash
python .../batch_pipeline/convert_tissue.py --jobs config.json -o ~/data/cohort --dry-run
python .../batch_pipeline/convert_tissue.py --jobs config.json -o ~/data/cohort
```

That writes `~/data/cohort_app_ready/` — the directory the app mounts at
`/spatial_data_dir` — containing one `<uuid>-spatial-viz.zarr` per tissue (image
pyramid, cells, transcripts, thumbnail) and a shared `tissue-set-manifest.json`.

### Config keys

`anndata`, `cell_labels`, `cell_levels` and `description` at the **top level** are
defaults every tissue inherits; the same key **on a tissue** overrides it, and
setting it to `null` on a tissue opts that tissue out. The only legal top-level
keys are those four plus `tissues` — anything else is **rejected**, so a typo in a
shared default fails loudly instead of quietly applying to nothing. A duplicate
`tissue_id` is rejected too. JSON has no comments, so don't add any.

| Key | Where | Required | Description |
| --- | --- | --- | --- |
| `tissues` | top level | **yes** | The list of tissues to convert. Must be non-empty. |
| `tissue_id` | tissue | **yes** | Card label, and the `sample` value matched in `anndata`. Must be unique across the config. |
| `xenium_dir` | tissue | **yes** | The Xenium run output directory. |
| `rounds` | tissue | no | Post-Xenium imaging rounds (see below). Omit for a tissue with no extra imaging. |
| `description` | both | no | Text shown on the tissue card. Omitted means no description. |
| `anndata` | both | no | A single `.h5ad` covering many tissues, split by its `sample` obs column (sample id == `tissue_id`). Without one, labels fall back to the run's own clusterings. |
| `cell_labels` | both | no | A celltypist/custom labels CSV as `PATH=BARCODE_COL` (e.g. `labels.csv=cell_id`). Name the ID column `cell_id`. |
| `cell_levels` | both | no | Cell hierarchy level names (e.g. `["aifi_l1", "aifi_l2"]`); must exist as columns in `cell_labels` or in the `anndata` obs. Without it the annotations are still selectable, just flat. |

Each entry in `rounds`:

| Key | Required | Description |
| --- | --- | --- |
| `name` | **yes** | Channel-name prefix for the round's planes. |
| `tif` | **yes** | The round's OME-TIFF. |
| `matrices` | no | Xenium Explorer alignment matrices, as a list. **Omit when the image is already on the morphology grid** — it is then resampled through the identity. Several matrices means the tissue was aligned in pieces: the image is warped once per matrix and composited with a per-pixel maximum. |
| `matrix` | no | Singular alias for a `matrices` list of one. Use either, not both. |
| `invert` | no | `true` inverts the round so dark brightfield tissue reads bright and composites over the fluorescence channels. Defaults to `false`. For an RGB round this yields a colour **negative** (H&E nuclei turn green), so leave it off for true-colour H&E. |

Because a missing `matrices` and a *genuinely* pre-aligned image look identical in
the config, be deliberate about which you mean — an image that should have been
warped but lost its matrix converts silently, just misregistered.

Rounds may be planar multi-channel (e.g. 2-channel BFMono/DAPI) or interleaved RGB
(e.g. H&E) — one output channel per plane, appended after the morphology channels.

### Input states it absorbs

Without being told which one it has:

- **classic Xenium output, or a new-style all-`.zarr.zip` bundle** — the latter
  gets a classic-layout shim (symlinks + a few rebuilt files, under
  `<output>_shims/`) built automatically via `data/make_classic_inputs.py`
- **rounds with or without an alignment matrix** — warped, or taken as pre-aligned
- **one master `.h5ad` for many tissues, a per-tissue `.h5ad`, or none** — with no
  AnnData, labels fall back to the run's own clusterings
- **runs with no `transcripts.parquet`** — the transcripts layer is simply hidden
  in the app; cells and the image still load

Runs are resumable: per-tissue status lives in `<output>_state.json`, finished
tissues are skipped on re-run (`--force` to redo), and each tissue logs to
`<output>_logs/<tissue>.log`. Tissues accumulate in one
`tissue-set-manifest.json` rather than overwriting each other.

### Command-line flags

The config carries the data; the command line carries only how to run.

| Flag | Description |
| --- | --- |
| `--jobs <config.json>` | **Required.** The config described above. |
| `-o`, `--output` | Output base; tissues land in `<output>_app_ready` (same convention as `prep -o`). |
| `--tissues ID...` | Convert only these `tissue_id`s from the config. |
| `--dry-run` | List what the config resolved to, and convert nothing. |
| `--force` | Re-run tissues already marked done. |
| `--skip-image` | Cells/transcripts only; leave the image untouched. |
| `--level <n>` | Morphology pyramid level to build from (0 = full resolution). |
| `--levels <n>` | How many pyramid levels to write (0 = all). |
| `--order <n>` | Warp interpolation: 1 = bilinear (default), 3 = cubic. |
| `--workers <n>`, `--min-free-gb <n>` | Warp thread count / disk headroom check. |

Channel display metadata is handled for you: the first four morphology channels get
the app's default palette, an RGB round keeps its natural red/green/blue so enabling
all three reads as true colour, and contrast windows are recomputed from the data.
An RGB round's three bands are pinned to one shared window — per-band auto-contrast
would move the neutral white point and oversaturate the tissue.

Note the app shows at most `MAX_ACTIVE_CHANNELS` (6) channels at once, so a
true-colour H&E round leaves room for three markers alongside it.

`merge_post_xenium.py` can also be run on its own. `--out <name>.zarr` writes
the OME-Zarr the app reads directly, building each pyramid level from the
matching source level so nothing is ever held at full size — this is what
`convert_tissue.py` uses. `--out <name>.ome.tif` writes a pyramidal OME-TIFF
instead, via a full-size intermediate on `--tmpdir`, for handing the merged
image to other tools.

### Running the conversion in Docker

`batch_pipeline/Dockerfile` packages `convert_tissue.py` and its dependencies
(including the zarr v2 / numcodecs pins the app's readers require) so you can
run a conversion without setting up Python locally. Build from the repo root
so the image can pick up `data/` alongside `batch_pipeline/`:

```bash
docker build -t convert-tissue -f batch_pipeline/Dockerfile .
```

Mount the directory containing your config (and the data it references) to
`/data`, then pass `--jobs` and `-o` with paths relative to that mount:

```bash
docker run --rm \
  -v /path/to/your/data:/data \
  convert-tissue \
  --jobs /data/convert_config.json -o /data/out --dry-run
```

Drop `--dry-run` to run the real conversion once the resolved tissues/rounds
look right — each tissue can take tens of minutes. Any other `convert_tissue.py`
flag (`--tissues`, `--force`, `--skip-image`, etc.) works the same way, appended
after `--jobs`/`-o`.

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

    // OPTIONAL — alternative cell segmentations, offered in a "Segmentation"
    // dropdown above the cell annotations ("Xenium segmentations", the tissue's
    // own outlines, is always the first option).
    // `path` is relative to cells/uns/ (allen format) or to the cells' shapes
    // element, e.g. shapes/cell_boundaries/ (SpatialData). A path ending in
    // .geojson is read as GeoJSON; anything else as a flat polygon-array group.
    // See "Alternative segmentations" below for both formats.
    "segmentations": [
      { "label": "Baysor",  "path": "baysor-cell-polygons.geojson" },
      { "label": "Proseg",  "path": "proseg" }
    ],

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
- `segmentations` lists alternative cell outlines as `{ "label", "path" }` entries;
  entries without a string `label` or a non-empty `path` are skipped. The tissue's
  normal outlines stay available as "Xenium segmentations", and the dropdown only
  appears when the list is non-empty.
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

#### Alternative segmentations
Each `segmentations` entry points at a file or zarr group stored next to the
tissue's default outlines:

| Format | Location of `path` |
| --- | --- |
| allen (`*-spatial-viz.zarr`) | `<uuid>-spatial-viz.zarr/cells/uns/<path>` |
| SpatialData | `<store>/shapes/<cells shapes element>/<path>`, e.g. `shapes/cell_boundaries/<path>` |

Both formats use the **same coordinates as the default outlines**: microns for
the allen format (the app scales them to image pixels), or the shapes element's
own coordinate system for SpatialData (the element's transform is applied).

**GeoJSON** (`path` ends in `.geojson`) — one Polygon per cell, in cell order:

```json
{
  "type": "GeometryCollection",
  "geometries": [
    { "type": "Polygon", "coordinates": [[[542.5, 589.4], [542.5, 591.4], [543.5, 591.4], [542.5, 589.4]]] },
    { "type": "Polygon", "coordinates": [[[557.5, 593.4], [563.5, 597.4], [565.5, 597.4], [557.5, 593.4]]] }
  ]
}
```

- The top level is a `GeometryCollection` (`geometries`) or a `FeatureCollection`
  (`features[].geometry`). Baysor's polygon output (a `GeometryCollection`, like
  `baysor-cell-polygons.geojson`) loads as-is.
- Each geometry is a `Polygon`. The first ring is the cell outline; holes are drawn
  but not required. Rings can have any number of vertices, and the count can vary
  from cell to cell. `MultiPolygon` and `null` geometries are not supported.
- Extra keys (`"cell": 0`, feature `properties`) are ignored. **Order is what
  matters:** polygon *i* is colored by row *i* of the cell table (obs).
- If the number of polygons differs from the length of the selected annotation
  (or counts), no order can be assumed: the cells are drawn in a single color, and
  the Cells layer menu warns that the labels and polygons don't line up. Fix the
  data so they match. The check uses the loaded values, not the `number_cells`
  attr. It skips "None" (all cells, one color) and never applies to the
  tissue's own **Xenium segmentations**, which color by index exactly as before.
- The file is fetched and converted in a web worker (loaders.gl
  `geojsonToBinary`), so it never blocks the page. Zoomed out, every polygon is
  drawn as a fill; zoomed in, only the polygons in view are drawn, with fills and
  outlines. These rules are fixed, so **View cells as** (Solid/Outline) is
  disabled while a GeoJSON segmentation is selected. As a guide, 1M polygons
  (~11M vertices, 264 MB) load in about 5 s.

**Flat polygon array** (any other `path`) — the same layout as the default
outlines, a zarr v2 group:

```
<path>/
  .zgroup
  .zattrs              {"polygon_offset": 50}      floats per cell
  polygon_vertices/    float32, length = n_cells × polygon_offset
```

Each cell's ring is stored as `x0, y0, x1, y1, …`, closed (the last vertex repeats
the first) and padded to `polygon_offset` floats by repeating that closing
vertex. Flat arrays go through the same pipeline as the default outlines.
Unlike GeoJSON polygons, they show a hover tooltip. Both formats follow the
annotation and counts coloring, and the same cell-count rule applies.

To try it at scale, `scripts/generate_mock_geojson_demo.py` writes a mock tissue
with 1M cells. Its default outlines and a GeoJSON segmentation hold the same
polygons, so you can compare the two:

```bash
uv run --group dev python scripts/generate_mock_geojson_demo.py ~/mock_1m_geojson
```

#### Finding a tissue on the landing page
The landing page shows **15 tissue cards per page** and only requests the thumbnails
for the page you are on, so a set with hundreds of tissues stays fast. Two floating bubbles sit over the grid — the search box at
the top and, at the bottom, the page numbers and result count together separated by a
divider — `|< < 1 2 3 4 > >| | 1–15 of 214 tissues`. On a
single-page result set the pager drops out and the bubble keeps just the count
(`3 of 100 tissues`). The cards run flush to the header and scroll behind the search
bubble.

The filter chips and saved views live in side panels that start **closed**; both open
from icons beside the search field, and the filter icon carries a badge with the number
of active filters so a closed panel can never hide one. On phones the panels open as
drawers over the cards instead of squeezing them.

The search box and the filter chips both apply to the **whole tissue set**, not
just the visible page, and they compose (chips AND search). The field's ✕, or `Escape`,
clears the term. Search is case-insensitive and token-AND: every whitespace-separated
word must match somewhere, in any order, so `node lymph` finds a Lymph Node.

Search covers, per manifest entry:

| Searchable | Not searchable |
| --- | --- |
| `majorLabel` (and legacy `tissueID`) | `channels` — present on only some entries, so a stain name would give misleading hit counts |
| `description` | `obsColumnsToKeep` |
| every `filterableMetadata` **key** and **value** (so `tissue type` matches `tissueType`) | `customColors` (obs column names and RGB values) |
| `nCells`, as the rendered chip text (`300`, `1.2M` and `300 cells` all match) | metadata values of exactly `Unknown`, which the cards hide too |
| `sampleInfo` labels and values | `segmentations` |
| the dataset key, when a human named it (`TIS05392-001-008_R1`); a random UUID key needs at least 8 characters typed | |

So editing a tissue's `description`, `sampleInfo` or `filterableMetadata` is what makes
it findable — the other manifest fields are deliberately excluded to keep results clean.

**App query parameters**

| Param | Effect |
| --- | --- |
| `?tissuePageSize=<n>` | Cards per page. Default `15`, clamped to `200`; anything that is not a positive integer is ignored. Read once on the initial navigation. |
| `?share=<blob>` | Opens a shared view directly (written by the share dialog; stripped from the URL on load). |

## Developers

Working on SpaceLab itself (the app, the server, or the package) uses Bun and
Docker rather than the `spacelab` package.

### Development setup

Prerequisites: [Bun](https://bun.sh), plus [Docker](https://docs.docker.com/get-docker/)
for the production build and Python + [uv](https://docs.astral.sh/uv/) for the
data-prep pipeline, the `spacelab` package and the Python tests.

Install Bun
```bash
curl -fsSL https://bun.sh/install | bash
```

Clone the repo and run the app with a small synthetic data set
```bash
git clone https://github.com/aifimmunology/spatial-data-explorer.git
cd spatial-data-explorer
bun install
bun run fixture                               # generate the synthetic data (needs uv)
DATA_DIR=tests/fixtures/synthetic-data bun run dev
```

That serves the app at `http://localhost:3000/` with the small synthetic
dataset. The dataset isn't committed (it is hundreds of zarr files);
`bun run fixture` generates it into `tests/fixtures/synthetic-data/` from the
scripts in `tests/fixtures/`, identically every time. All commands are run from
the repo root.

To build and run the `spacelab` package from your checkout:
```bash
./py/build.sh                                        # vite build → bundled into py/, then uv build
uv tool install --force py/dist/spacelab-*.whl       # puts `spacelab` on your PATH
```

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
data handy, generate the synthetic dataset with `bun run fixture` and use
`DATA_DIR=tests/fixtures/synthetic-data`, as in [Development setup](#development-setup).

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
the image without real data, generate the synthetic fixture with
`bun run fixture` and mount it:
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

The e2e suite runs against a deterministic synthetic dataset in
`tests/fixtures/synthetic-data/`: one standard tissue and one scverse
SpatialData tissue, each with a GeoJSON segmentation. It isn't committed —
generate it first, then build and run the suite:

```bash
bun run fixture        # tests/fixtures/generate_fixture.py; needs uv
bun run build
bun run test:e2e       # first time: bunx playwright install chromium
```

Its on-disk contract is documented in `tests/fixtures/FIXTURE_CONTRACT.md`. For
a large demo, `scripts/generate_mock_geojson_demo.py` writes a 1M-cell tissue
(see [Alternative segmentations](#alternative-segmentations)). See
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
