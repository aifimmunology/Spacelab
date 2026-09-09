# Conversion reference — `data/`

## What conversion produces

```
<-o base>_app_ready/
├── tissue-set-manifest.json          # one entry per tissue, keyed by dataset uuid
└── <uuid>-spatial-viz.zarr/          # one per tissue
    ├── 0/                            # OME-Zarr image pyramid (zarr v2, 5-D [1,C,1,H,W] uint16)
    ├── cells/                        # anndata-style zarr: obs, uns/polygon_vertices, X
    ├── transcripts/                  # positions/, q_scores/, density/gene/
    ├── gene_panel.json
    └── thumbnail.png
```

`-o` is a **base** path: `-o /data/out` writes `/data/out_app_ready/`. The base
directory itself holds staging/working files (extracted tars, per-uuid scratch);
the `_app_ready` sibling is what `DATA_DIR` points at.

The full on-disk contract the app reads is `tests/fixtures/FIXTURE_CONTRACT.md`
in the repo — authoritative when a tissue loads but renders wrong.

## `data/prep_xenium_data.py` (Xenium and Atera)

Atera output is Xenium-shaped and goes through this same script; there is no
Atera-specific flag.

### Two input modes — pick exactly one

**1. Local directories or archives (`-d`).**

```bash
python data/prep_xenium_data.py -d /path/to/run1 [/path/to/run2 ...] -o /path/to/out
```

Each entry may be a Xenium run output directory or a `.tar` / `.tar.gz` / `.tgz`
archive. Archives are extracted into the `-o` base directory and a single
wrapper folder is flattened automatically. Every re-run re-extracts, wiping the
prior extraction of that archive.

Everything else is optional, with these fallbacks:

- tissue ID ← the `TIS*`/`CP*`/`TSS*`/`TMA*` token in the directory/archive name
  (`output-XETG00517__0076430__TIS10744-002-005__…` → `TIS10744-002-005`).
  Pass `-t` when the name carries no such token; the count must match `-d`.
- gene panel ← `gene_panel.json` inside each run directory.
- image ← `morphology_focus/morphology_focus_0000.ome.tif` (XOA v3 path) else
  `morphology_focus/*.ome.tif` (XOA v4+ path). The two take different code
  paths; v4+ rewrites channels through `omeconvert.py` first.
- cells ← `cells.zarr.zip`; transcripts ← `transcripts.zarr.zip` /
  `transcripts.parquet`. Without a cellcharter h5ad the cells object is built
  from the run's own `cell_feature_matrix`.

**2. Manifest-only — no conversion at all.**

```bash
python data/prep_xenium_data.py --manifest /path/to/out_app_ready [-m sample.visitName] [--description "..."]
```

Rebuilds `tissue-set-manifest.json` by scanning the `*-spatial-viz.zarr` folders
already in that directory. Writes nothing else. Use it after moving/removing a
tissue, or when a manifest was lost — not to fix a broken tissue.

### Flags

| Flag | Description |
|---|---|
| `-d`, `--dirs` | Local run directories or `.tar`/`.tar.gz`/`.tgz` archives. |
| `-o`, `--output` | Output **base** path (default `spatial-viz-tmp`); app-ready output goes to `<base>_app_ready`. |
| `-t`, `--tissue-ids` | Tissue / batch IDs, one per `-d` entry. Optional; derived from the input name when omitted. |
| `-a`, `--anndata` | One combined `.h5ad` for all tissues. Split per tissue by the `sample` obs column, whose values must equal the tissue IDs. |
| `-l`, `--cell-labels` | Labels CSV as `PATH=BARCODE_COL` (e.g. `labels.csv=cell_id`). |
| `-g`, `--gene-panel` | Gene panel JSON paths. Falls back to each run dir's `gene_panel.json`. |
| `-i`, `--ome-tiff-image` | Custom OME-TIFF images, overriding auto-discovery. These skip the `omeconvert.py` rewrite and go straight to `bioformats2raw`. |
| `-m`, `--metadata` | Column names to expose as filter chips on the tissue-selection page (e.g. `sample.visitName`). Resolved from `--anndata` obs columns. |
| `--cell-levels` | Cell hierarchy level names (e.g. `label_L1 label_L2 label_L3`); each must exist in the labels/obs columns. |
| `--description` | Description shown on every tissue card. Omit for none. |
| `--skip-tiff-processing` | Skip OME-TIFF → OME-Zarr conversion. Only when the images in the output are already converted. |
| `--manifest <dir>` | Manifest-only mode (above). |
| `--test` | Run the script's self-tests and exit. Cheap smoke test of an environment. |

`--test` is the fastest way to prove an environment can run prep at all.

### Multi-tissue in one call

`-d` accepts several inputs and produces one `_app_ready` directory with one
manifest entry per tissue — that is the right tool for a handful of tissues. One
combined `-a` h5ad covers all of them (split by `sample`). Prefer the batch
pipeline once inputs are large tars, live on a mounted data volume, or need
post-Xenium image merging — see `batch.md`.

## `data/prep_cell_dive_data.py` (CellDIVE)

Merges the single-channel OME-TIFFs listed in an Aperio `.afi` ImageList into one
pyramidal OME-TIFF, converts it to OME-Zarr with `bioformats2raw`, injects viewer
metadata plus a QC thumbnail, and writes/updates the `channels` block of
`tissue-set-manifest.json` for that tissue.

```bash
python data/prep_cell_dive_data.py --afi run.afi --output-dir /path/to/out_app_ready
```

| Flag | Description |
|---|---|
| `--afi` | Path to the `.afi` ImageList (required). Dictates channel order and names; `<Path>` entries resolve relative to the `.afi`. |
| `--output-dir` | Output directory (required). This *is* the app-ready directory — no `_app_ready` suffix is added. |
| `--uuid` | Output name stem (default: `.afi` basename) → `<uuid>-spatial-viz.zarr`, and the manifest key. |
| `--files` | Explicit channel files, matched to the `.afi` by basename (order/names still come from the `.afi`). |
| `--tile` | Tile size, default 1024. |
| `--no-pyramid` / `--pyramid-levels N` | Flat output / force sub-resolution count. |
| `--no-zarr` | Stop after the merged OME-TIFF. |
| `--max-workers` | `bioformats2raw` workers (default 8). |
| `--keep-merged` | Keep the intermediate OME-TIFF. |
| `--bf2raw` | Path to the `bioformats2raw` executable. |

CellDIVE output is **image-only**: no `cells/`, no `transcripts/`, no
`gene_panel.json`. The validator warns about those; that is expected. Peak RAM is
about one full-resolution channel plane.

To place CellDIVE tissues alongside Xenium tissues, point `--output-dir` at the
existing `*_app_ready` directory — the script merges into the manifest already
there rather than replacing it.

## Editing the manifest afterwards

`tissue-set-manifest.json` is the supported customization surface: `majorLabel`,
`description`, `filterableMetadata`, `sampleInfo`, `channels` (contrast),
`obsColumnsToKeep`, `customColors`. Field-by-field semantics live in the
"Customizing the tissue manifest" section of the repo `README.md`. Two traps:

- Re-running prep regenerates `channels`, discarding hand-tuned contrast. Tune
  after the final conversion run.
- A manifest key must match its directory name exactly
  (`"<key>"` ↔ `<key>-spatial-viz.zarr`). A key with no directory renders a card
  that fails to load; a directory with no key is invisible. The validator flags
  both.
