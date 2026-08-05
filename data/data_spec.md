# Spatial Data Explorer

This document describes how to prepare Xenium data for the app, and the structure of the
data the backend is expected to serve.

## Convert data

### 1. Assemble the data

Put one directory of Xenium output per tissue under a single data directory:

```
data_directory/
├── tissue1/
├── tissue2/
└── ...
```

### 2. Generate a config

```bash
python prep_xenium_data.py -d data_directory/ --generate-config
```

This scans each tissue directory and writes `data_directory/xenium-config.json`,
autopopulating what it can find: the `morphology_focus/` OME-TIFFs, `cells.zarr.zip`,
`transcripts.zarr.zip`, `transcripts.parquet`, `gene_panel.json`, `rootPath` and the
tissue ID (the directory name, also used as the default `majorLabel` and `description`).

If the config already exists you are prompted before it is overwritten.

### 3. Edit the config

Anything that can't be discovered from the directory layout is left as `null` for you to
fill in — an AnnData object, CSV cell labels, extra images (e.g. brightfield) and their
alignment matrices, and hierarchical annotation groupings. Every optional section may stay
`null` to skip it.

Key points:

- **All paths are relative to that tissue's `rootPath`** (absolute paths are honoured too).
  A multi-tissue AnnData path is always treated as absolute, since it lives outside the
  per-tissue data directories.
- **`image`** is keyed by channel name; those keys become the channel labels in the app,
  overriding whatever the TIFF says. A file contributing several channels is expanded to
  `<key> 0`, `<key> 1`, ....
- **`legacyXeniumTif`** selects the pre-v4 handling (per-file JPEG-2000 tile validation,
  corrupt channels excluded) when `true`, and the XOA v4+ handling when `false`.
- **`alignmentMatrix`** is a 3x3 Xenium alignment CSV; the image is warped onto the grid of
  the first image that has no alignment matrix.
- **`cells.segmentations`** and **`transcripts.positions`** accept the native Xenium formats
  (`cells.zarr.zip`, `transcripts.parquet`) or GeoJSON, which is converted to the same
  layout.
- **`cells.anndata`** is optional. Without it, per-cell counts come from the run's own
  `cell_feature_matrix/`. With `isMultiTissue: true` the object is read once and split by
  `splitObsColumn` == `splitKey`; `splitObsColumn` must also be listed in `obsToKeep`.
- **`hierarchicalCategories`** takes one or more groupings of columns; the first column of
  each grouping is the parent level.

### 4. Convert

```bash
python prep_xenium_data.py --config data_directory/xenium-config.json
```

The whole config — and every path in it — is validated first, and the run aborts with the
complete list of problems before any long-running work starts.

Output goes to the config's `outputPath`: one `<uuid>.zarr` per tissue (image pyramid,
`cells`, `transcripts`, `gene_panel.json`, `thumbnail.png`, `tissue_info.json`) plus
`tissue-set-manifest.json`.

### Reruns

```bash
# everything except the image -> OME-Zarr conversion
python prep_xenium_data.py --config xenium-config.json --skip-tiff-processing

# regenerate only tissue-set-manifest.json from the already-processed outputPath
python prep_xenium_data.py --config xenium-config.json --manifest
```

Reruns reuse each tissue's existing `<uuid>.zarr` (matched via the `tissue_info.json`
written inside it), so outputs are updated in place rather than duplicated.

### Exit codes

`0` success · `1` the run was aborted (bad config, missing paths, or a tissue that could
not be converted correctly) · `2` incorrect usage. A non-zero exit means at least one
tissue produced no usable output, so a pipeline should stop rather than publish the
partial result. When a run aborts partway, the tissues that did finish keep their entries
in the manifest and the failed tissue's half-built zarr is removed.

### Self-tests

```bash
python prep_xenium_data.py --test
```

## Running in the container

`entrypoint.sh` implements the NoCode data contract:

- `INPUT_DIR` — one directory of Xenium output per tissue, and/or `.tar`/`.tar.gz`/`.tgz`
  archives of them (unpacked with the wrapper directory stripped).
- `OUTPUT_DIR` — receives only the final app-ready artifacts.

With no arguments it stages the input, generates a config, converts, and copies the result
to `OUTPUT_DIR`. Any arguments you pass to the container are forwarded straight to
`prep_xenium_data.py` instead (e.g. `--test`).

To use a hand-edited config, mount it into `INPUT_DIR` as a single `*config*.json`. Two
caveats:

- The entrypoint rewrites only `outputPath` (to its internal staging area). Every
  `rootPath` in the config must therefore be an **in-container** path — the path as seen
  inside `INPUT_DIR`, not the one on your workstation.
- Exactly one `*config*.json` may be present; more than one is an error rather than a
  silent pick.

## Serve the data

Point `DATA_DIR` at the `outputPath` directory and start the app:

```bash
export DATA_DIR=/path/to/spatial-data-app-ready
bun run start
```

## Data spec

The app reads, per tissue uuid:

- **Dataset info** — `<uuid>.zarr/gene_panel.json` (species, tissue type, chemistry)
- **Tissue list** — `tissue-set-manifest.json` (majorLabel, description, nCells,
  filterableMetadata, channels)
- **Image layer** — `<uuid>.zarr/0/` (OME-Zarr multiscales + omero channel metadata) and
  `<uuid>.zarr/thumbnail.png`
- **Cell layer** — `<uuid>.zarr/cells/` (AnnData zarr: `X` expression, `obs` annotations,
  `obsm/X_umap`, `uns/polygon_vertices` + `polygon_offset`, and the `obs_groups`,
  `annotation_dropdown_options`, `X_gene_names`, `celltype_hierarchy` /
  `celltype_hierarchies` attrs)
- **Transcript layer** — `<uuid>.zarr/transcripts/` (`positions/<gene_idx>`,
  `q_scores/<gene_idx>`, `density/gene` for the density tile)

### Image layer

The image pyramid is produced with `bioformats2raw` (install with
`conda install -c ome bioformats2raw`), which the script invokes for you.

See: https://github.com/hms-dbmi/viv/blob/main/sites/docs/tutorial/README.md
