# Synthetic fixture contract

What a `DATA_DIR` directory must contain for the app to fully work. Derived by
reading the app loaders (authoritative files noted per section). The generator
(`generate_fixture.py`) implements this; `tests/python/test_fixture_generator.py`
validates the committed output against it. If a loader changes its on-disk
expectations, update all three together.

```
DATA_DIR/
├── tissue-set-manifest.json
└── <uuid>-spatial-viz.zarr/       # one per tissue; <uuid> is the manifest key
    ├── thumbnail.png              # optional (landing-page card)
    ├── gene_panel.json            # effectively required (Data info tab)
    ├── 0/                         # OME-Zarr image pyramid — zarr v2 ONLY (viv/zarr.js)
    ├── cells/                     # anndata-style zarr (zarrita)
    └── transcripts/               # zarrita + raw .zattrs fetches (v2 required)
```

Write **everything as zarr v2** (`.zgroup`/`.zattrs`/`.zarray`): the viv image
reader only supports v2, and two `.zattrs` files are fetched as literal URLs.
Compressors safe for both in-browser readers: `zlib`, `gzip`, `blosc`, or none.

## tissue-set-manifest.json (App.tsx, MultiTissueLandingPage.tsx, CellsLayer.tsx)

A JSON **object** (not array): `{ "<uuid>": entry, ... }` — the key builds every
data URL (`${ROOT_URL}/${uuid}-spatial-viz.zarr/…`). Entry fields, all optional:
`majorLabel` (card heading; legacy fallback `tissueID`), `description`, `nCells`
(string), `filterableMetadata` (string or string[] values; `"Unknown"`/falsy
skipped; `platform` also feeds the header), `sampleInfo` ([{label, value}]),
`channels` ([{label, window:{min,max,start,end}}] — contrast overrides matched to
omero channels **by label**), `obsColumnsToKeep` (string[] allowlist for the
annotation dropdown), `customColors` ({col: {continuous, colors}} — RGB triples
0–255; gradients need ≥2 stops).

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
`annotation_dropdown_options` (["None", ...obs cols]; names in
HIDDEN_CELL_ANNOTATION_FIELDS are filtered), `celltype_hierarchy` ({} ok),
`X_gene_names` (column order of `X`). Prepared Xenium datasets additionally
record `assistant_expression_missing_cell_count`,
`assistant_expression_missing_cell_fraction`, and
`assistant_expression_missing_cells_zero_filled`; these describe barcode-row
alignment and must not be inferred from the expression transform.

- `uns/polygon_vertices`: **required**, 1-D float32, length
  `n_cells * polygon_offset`, `[x0,y0,x1,y1,…]` per cell, closed rings, microns.
  `polygon_offset` 50 hits the exact-copy "high" resolution path.
- `obs/<col>` categorical: a **group** with `.zattrs.categories` (the attr is
  what the app reads) + `codes` int8 array. Continuous: a plain float array.
  Column names matching `/cluster/i` are always treated as categorical.
- `X`: optional `(n_cells, n_genes)` float32 dense matrix for counts/scores
  cell coloring, sliced by column. New production output uses bounded row chunks
  with one gene per chunk; the browser also supports legacy five-gene chunks.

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
