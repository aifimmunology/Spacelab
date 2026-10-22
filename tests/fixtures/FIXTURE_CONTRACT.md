# Synthetic fixture contract

What a `DATA_DIR` directory must contain for the app to fully work. Derived by
reading the app loaders (authoritative files noted per section). The generator
(`generate_fixture.py`) implements this; `tests/python/test_fixture_generator.py`
validates the generated output against it. If a loader changes its on-disk
expectations, update all three together.

The fixture is generated and committed (`bun run fixture` regenerates it). It has
one tissue per format: `synthetic-tissue-01` in the
allen format below, and `synthetic-tissue-02` as a SpatialData store (see
[SpatialData tissues](#spatialdata-tissues)), written by
`generate_spatialdata_fixture.py` with `spatialdata` 0.7.3 (zarr v3, consolidated
metadata, points as a directory of parquet parts). Its only prep sidecar is the
Hilbert LOD transcript store `points/transcripts/points.zarr`, built with a small
`P` (64) so each gene has levels to stream; cells are read from the parquet. Both list a
flat alternative segmentation in the manifest's `segmentations`:
`cells/uns/alt-cells/` and `shapes/cell_boundaries/alt-cells/`, a zarr v2 group
of `polygon_vertices` + `polygon_offset` attr holding closed rings with 6-12
distinct vertices (padded to a fixed stride), one per cell in cell order.

```
DATA_DIR/
├── tissue-set-manifest.json
└── <uuid>-spatial-viz.zarr/       # one per tissue; <uuid> is the manifest key
    ├── thumbnail.png              # optional (landing-page card)
    ├── gene_panel.json            # effectively required (Data info tab)
    ├── 0/                         # OME-Zarr image pyramid (viv 0.20 / zarrita)
    ├── cells/                     # anndata-style zarr (zarrita)
    └── transcripts/               # zarrita + raw .zattrs fetches (v2 required)
```

Write **everything as zarr v2** (`.zgroup`/`.zattrs`/`.zarray`): two `.zattrs`
files are fetched as literal URLs, and the prep scripts pin zarr<3. (The image
reader, viv 0.20 on zarrita, accepts v2 or v3.)

This is the contract for the default (`allenSpatialData`) format. A manifest
entry with `"dataSourceType": "spatialData"` is read by a separate loader with
its own contract — see [SpatialData tissues](#spatialdata-tissues) at the end.
Compressors safe for both in-browser readers: `zlib`, `gzip`, `blosc`, or none.

## tissue-set-manifest.json (App.tsx, MultiTissueLandingPage.tsx, CellsLayer.tsx)

A JSON **object** (not array): `{ "<uuid>": entry, ... }` — the key builds every
data URL (`${ROOT_URL}/${uuid}-spatial-viz.zarr/…`). Entry fields, all optional:
`majorLabel` (card heading; legacy fallback `tissueID`), `description`, `nCells`
(string), `filterableMetadata` (string or string[] values; `"Unknown"`/falsy
skipped; `platform` also feeds the header), `sampleInfo` ([{label, value}]),
`channels` ([{label, window:{min,max,start,end}}] — contrast overrides matched to
omero channels **by label**), `obsColumnsToKeep` (string[] allowlist for the
annotation dropdown — the only filter on it, for both formats; absent = every obs
column), `customColors` ({col: {continuous, colors}} — RGB triples
0–255; gradients need ≥2 stops), `segmentations` ([{label, path}] — alternative
outlines under `cells/uns/<path>` (allen) or the cells' shapes element
(SpatialData): a zarr group of `polygon_vertices` + `polygon_offset` attr, in cell
order — `scripts/geojson_to_flat_zarr.py` converts a GeoJSON to it; same units as
the default outlines).

## Image: `<uuid>-spatial-viz.zarr/0/` (ImageLayer.tsx, dataLoaders.ts useOMEZarrConfig)

**Hard-required** — without a loadable image the app never leaves the loading
screen. OME-Zarr v2 multiscales: group `.zattrs` with `multiscales[0].datasets[].path`
+ `axes` (TCZYX) and `omero.channels` (`label`, `color`, `active`,
`window{min,max,start,end}`). Arrays are **5-D `[1, C, 1, H, W]`** uint16,
chunks `(1,1,1,256,256)`. Pixel size is hardcoded app-side: 0.2125 µm/px.

## Cells: `cells/` (dataLoaders.ts, CellsLayer.tsx, workers/polygonsProcessing.ts)

Group attrs: `major_version` **6** (warn-gated vs supportedXeniumVersions.ts),
`minor_version` (0/1/2), `number_cells` (**required** — Info tab throws without
it), `spatial_units`, `polygon_offset` (**floats per polygon** = 2 × vertices),
`annotation_dropdown_options` (["None", ...obs cols]; sets the dropdown's order —
obs columns it omits, from `obs/.zattrs` `column-order`, are appended), `celltype_hierarchy` ({} ok),
`X_gene_names` (column order of `X`).

- `uns/polygon_vertices`: **required**, 1-D float32, length
  `n_cells * polygon_offset`, `[x0,y0,x1,y1,…]` per cell, closed rings, microns.
  `polygon_offset` 50 hits the exact-copy "high" resolution path.
- `obs/<col>` categorical: a **group** with `.zattrs.categories` (the attr is
  what the app reads) + `codes` int8 array. Continuous: a plain float array.
  Column names matching `/cluster/i` are always treated as categorical.
- `X`: optional `(n_cells, n_genes)` float32 dense matrix for counts/scores
  cell coloring, sliced by column.

## Transcripts: `transcripts/` (dataLoaders.ts, TranscriptsLayer.tsx, workers/, BlendedHeatmap.tsx)

Group attrs: `major_version` **5**, `minor_version` 0, `number_genes` and
`number_rnas` (**both required** — Info tab), `spatial_units`.

- `positions/.zattrs`: fetched as a **raw URL** — must literally exist:
  `{"gene_names": [...], "info": ...}`. The gene's **index** is the dataset name.
- `positions/<i>`: **2-D `(N, 2)` float32** (shape[0] is used as the count; a
  flat 1-D array breaks the worker). `q_scores/<i>`: 1-D `(N,)` float32.
- **q_scores must be ≥ 30** — the default quality threshold drops anything below.
- `density/gene/`: CSR grid for the blended-heatmap ("Paired") mode. `.zattrs`
  (raw URL): `{origin:{x,y}, gene_names, rows, cols}`. `indptr` int32 length
  `n_genes*rows + 1` (genes stacked vertically), `indices` int32 in `[0, cols)`,
  `data` int counts. Bins are 10 µm.

## Units

Image is in pixels; polygons, transcript positions, and the density grid are in
**microns**. The app multiplies micron coordinates by `omeTiffScaleFactor`
(4.7058823 px/µm ⇒ 0.2125 µm/px), so coordinates must span
`[0, image_px * 0.2125]`.

## gene_panel.json (dataLoaders.ts)

`{"payload": {"panel": {"species", "tissue", "num_gene_targets"}, "chemistry": {"version"}}}` —
fetched with no catch; generate it well-formed.

## SpatialData tissues

(`src/components/spatialDataLoaders.ts`, `src/spatialdata/*`, `src/workers/spatialdata*.worker.ts`)

Manifest entry `"dataSourceType": "spatialData"`; `<uuid>.zarr` is a
SpatialData store (zarr v3 + consolidated `zarr.json`, or zarr v2 + `.zmetadata`),
read as-is. Consolidated metadata is **required** unless the manifest's
`spatialDataElements` names every element: HTTP can't list directories. Element
kinds used (first in sorted order unless `spatialDataElements` picks one):

- `images/<name>`: **required** OME-NGFF multiscale (0.4 or 0.5), any axis order
  containing `c`, `y`, `x`. `omero.channels` needs only `label`; missing
  `window`s are computed from the smallest level (p1/p99, prep's rule). World
  space is this image's level-0 pixel grid. Recommended y/x chunks ≤ 1024 px:
  viv's tile edge is the level-0 chunk edge, and above `LARGE_IMAGE_TILE_PX`
  (1024) the viewer warns that tiles are large and performance may suffer.
- `shapes/<name>/shapes.parquet` (one file, or a directory of `part.<i>.parquet`):
  GeoParquet with a WKB geometry column (Polygon/MultiPolygon; the first exterior
  ring is drawn, padded or resampled to ≤64 vertices) and a pandas index column.
- `tables/<name>`: AnnData (`obs`, `var`, `X`). Cells are in **table order**
  everywhere: shapes are joined to it by the obs column named like the shapes'
  index (e.g. `cell_id`), else by row order when the counts match, else cells go
  unannotated. `obs` columns: `categorical` (categories as a child array),
  `string-array`, numeric (int64 ok), `nullable-*`. Every obs column is offered
  in the annotation dropdown; a categorical/string column with more than
  `MAX_PLOTTABLE_CATEGORIES` (100) categories, e.g. `cell_id`, is listed but
  selecting it shows a "too many categories" alert instead of plotting (both
  formats). `X`: dense or `csc_matrix` (a `csr_matrix` X
  leaves Counts/Scores unavailable); `var` index = gene names (the transcript
  gene list when there is no `points.zarr`).
- `points/<name>/points.parquet` (one file or `part.<i>.parquet`): columns `x`,
  `y`, the `spatialdata_attrs.feature_key` column, and optionally `qv` (quality
  filter; absent = no filtering). No per-gene index is needed or used.
- Every element's `coordinateTransformations` (identity/scale/translation/affine/
  sequence) must reach a coordinate system the image also has (`global` preferred).
- The server must support HTTP `Range` requests (parquet footers and columns).
- Optional sidecars from `data/prep_spatialdata.py` (coordinates in the element's
  own units, mapped by its transform). Each is used when present, else the
  parquet above is read:
  - `shapes/<name>/shapes.zarr`: like `cells/` — attrs `polygon_offset`,
    `number_cells` (must equal the app's cell count, else ignored),
    `uns/polygon_vertices` in table order, NaN for a cell without an outline.
  - `points/<name>/points.zarr`: the Hilbert LOD transcript store (zarr v3,
    sharded; root attr `format: "hilbert-lod-points"`, `format_version` 1;
    layout in `docs/transcript-lod.md`), streamed by viewport. The gene list
    is its `genes` attr; there is no Q-score filtering. `?hlod=off` ignores it.
    Stores from older prep runs are instead zarr v2 like `transcripts/` —
    `positions/<i>`, `q_scores/<i>` (gene list in `positions` attrs
    `gene_names`), `density/gene` CSR, root attr `number_rnas` — and still load.
  - `images/thumbnail.png`: the landing-page card (optional; "No preview" without it).
