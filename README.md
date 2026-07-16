# React + DeckGL visualization app for Xenium data
Visualize Xenium data in an interactive app using React, DeckGL, and Viv. 

![App screenshot](./home/workspace/public/xenium-viz-app-screenshot.png)

  

## Clone the repo

```
git clone https://github.com/aifimmunology/data-apps-vis.git
cd data-apps-vis/apps/spatial-react
```

## Get data

Data is prepared with `data/prep_xenium_data.py`. It converts Xenium run output into the OME-Zarr + cells/transcripts format the app reads and writes a `tissue-set-manifest.json` describing each tissue. Output is written to `/home/workspace/spatial-viz-tmp_app_ready`.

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

You can also follow `data/get_data_and_deploy.ipynb` for an end-to-end example.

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

### Customizing the tissue manifest
`tissue-set-manifest.json` is keyed by dataset UUID, one entry per tissue. After
it is generated you can hand-edit any entry to customize how the tissue appears.
All of the fields below are optional — anything missing or malformed falls back
to the default behavior, so a bad edit only affects the one thing it touches.

```jsonc
{
  "<dataset-uuid>": {
    "majorLabel": "Healthy Donor 3",          // primary heading on the tissue card
    "description": "…",
    "nCells": "123,456",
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

    // OPTIONAL — custom colors, keyed by obs annotation column (same name the
    // app shows in the cell-annotation dropdown). The value's TYPE selects the
    // behavior for that column:
    "customColors": {

      // CATEGORICAL column → an object of { category: [R, G, B] } (0–255).
      // Any category you omit keeps its default palette color.
      "cellType": {
        "T cell": [150, 150, 150],
        "B cell": [200, 50, 50]
      },

      // CONTINUOUS column → an ordered list of >= 2 [R, G, B] stops (0–255),
      // low → high. The app smooths them into a linear gradient. Omit a column
      // (or provide fewer than 2 valid stops) to fall back to the viridis scale.
      "expressionScore": [[13, 8, 135], [156, 23, 158], [237, 121, 83], [240, 249, 33]]
    }
  }
}
```

Notes:
- `majorLabel` is the generalized card heading — set it to anything (sample name,
  condition, donor, etc.), not just a tissue ID.
- `sampleInfo` is an ordered list of `{ "label", "value" }` rows shown in the
  Data info tab (between Platform and Gene Panel Info). Omit it, or leave it empty,
  to show nothing; rows missing a `label` are skipped.
- `customColors` is per-tissue and per-obs-column. A column mapped to an **object**
  is treated as categorical; a column mapped to a **list** is treated as a
  continuous gradient.
- Custom continuous gradients apply to continuous cell annotations only — the
  gene-expression ("view as counts") overlay and transcript heatmap stay viridis.
- Colors are `[R, G, B]` integers in `0–255`. Malformed values are ignored
  individually and fall back to the default color/scale.

## Build Docker image  

```bash
docker build -t spatial-app .
```

```bash
docker run -e DATA_DIR=/spatial_data_dir -p 3000:3000 -v /path/to/data/dir:/spatial_data_dir spatial-app
```

The app and data will be running at `http://localhost:3000/`



## Versions   

### 0.22.0
- Image save: added a toggle to show/hide the legend, and made the legend more compact.
- Transcript/gene score weights UI refinements — button layout and spacing.
- Sidebar button updates and improved home page icons.
- Updated the share icon.

### 0.21.0
- Hiding the tissue image layer now pauses tile fetching and clears the leftover low-res image from the viewer.
- Fixed the sidebar panel toggle icons (filters and saved views), which now render and correctly reflect their open/closed state.
- Cells legend UX improvements.
- Fixed a bug affecting polygon gene score sharing.
- Clearer "back to tissue selection" button icon.

### 0.20.0
- Overhauled the UI/UX with a responsive layout that adapts to phones and small screens, plus accessibility improvements (screen-reader labels, keyboard navigation, and reduced-motion support).
- Dark mode polish: deeper blue accent for buttons and controls, and scroll bars / native controls now follow the light/dark theme.
- Added a Cells setting to adjust the outline line width when viewing cell polygons as outlines.
- Reorganized the header menus — "Download view as image" now lives in the Save menu.
- Fixes: hidden cell categories no longer appear in the downloaded image legend, and cluster annotations are always treated as categorical.

### 0.19.0
- Scale bar now snaps to clean, rounded distances (e.g. 2 mm, 900 µm, 900 nm) and its bar length grows/shrinks with a smooth animation as you zoom, drawn as a thick rounded line; downloaded images reproduce it exactly.
- Refreshed UI icons across the app using Material Symbols.

### 0.18.1
- Fresh datasets now seed with 4 markers displayed by default (down from the hard cap) so the initial view isn't overloaded, falling back to however many markers exist when fewer are available.

### 0.18.0
- Tissue markers: choose which marker channels are displayed (add/remove via a searchable, alphabetized list), quickly isolate a single marker, and adjust per-channel contrast and gamma from a controls toggle on each marker.
- Sidebar badge showing the number of currently visible markers, matching the cells and transcripts layers.
- Downloaded images now include a marker legend (color + name) for the visible markers.
- New animated loading screen with cycling status messages, plus an on-canvas indicator while image tiles stream in during pan/zoom.
- Added a "hide interface" clean view (toggle in the header; restore button in the top-right) that keeps only the image and scale bar.
- Fixed a channel-overload error that could occur on datasets with many markers.

### 0.17.0
- Cell annotation hierarchies now group correctly regardless of level naming: fine-grained cell types are nested under their parent labels for any hierarchy scheme (e.g. `label_L1/L2/L3` or `label_coarser/coarse/medium/fine`), instead of each fine label rendering as its own group.
- Hierarchy levels are surfaced at the top of the cell annotation dropdown in their declared order.
- Data prep: use processed adata and metadata.

- Score cell polygons by a weighted gene signature in the transcripts view: enter a set of genes (with optional per-gene weights) to color cells by their combined gene score, with the score scale included in the downloaded image.
- Added an option to calculate gene scores as the mean of per-gene z-scores.
- Improved the gene-weights UX and various transcripts-view refinements, plus clearer alert messages.
- Updated the header icons.
- Data prep: use log1p normalization for expression (and skip it for gene-score inputs).

### 0.16.0
- Added a "Counts" option to the transcripts view: color the cell polygons by a gene's per-cell expression (from `cells.X`) with the viridis scale, overriding the current cell annotation. Click a gene in the legend to show it, and the downloaded image includes that gene's expression scale legend.
- The most recent of "counts" vs. a cell annotation always wins — selecting a cell annotation exits counts mode (defaulting the transcripts view back to points).
- Paste a list of genes into the transcripts gene picker — commas, semicolons, whitespace, newlines, and Python-style quoted lists (e.g. `"AIM2", "MS4A1"`) all work; any pasted genes not in the panel are listed in a dismissible alert.
- Saved views now show how many slots are used (e.g. 3/10), with a warning as it fills up and a notice that saving past the cap evicts the oldest view.
- Image-layer channel default colors are now configured in the app (the third channel now defaults to pink).
- Data prep: write the dense per-cell expression matrix with its gene-name list (`X_gene_names`) to support the counts view, plus CSR handling and other updates.

### 0.15.0
- Reworked the Share menu UI/UX with smoother menu open/close animations.
- Refreshed several UI labels and the browser tab name.

### 0.14.0
- Share the current view as a link: encodes the selected tissue, all layer settings (image channels/contrast/colors, cell annotation + hidden categories, transcript genes/view/sizes), per-layer visibility, and pan/zoom — opening the link reconstructs it. Malformed links fall back to the landing page with a warning.
- Save views to the browser: bookmark the current view (with a thumbnail), then reopen, delete, or clear them from a "Saved views" panel on the tissue selection screen (up to 10 kept).
- Moved the image-download button into the header, alongside new Share and Save buttons.
- Header title and the Data info tab now show the platform (e.g. Xenium); the cells and transcripts sections appear only when present in the dataset.
- Added a pulsing Allen-color loading bar across the top of the viewer while data loads, plus consistent thin outlines on the header and side panels.
- Renamed the app to "Spatial Data Explorer" and removed the `dataset_config.json` dependency.
- Data prep: tissue-card descriptions now come from an optional `--description` flag instead of `dataset_config.json`.
- Fixed image contrast limits and layer visibility leaking between tissues.

### 0.13.0
- Internal refactor: extracted the sidebar into its own `SideBarMenu` component, and split the DeckGL canvas (`DeckLayers`) apart from the app shell — which now lives in a top-level `App` component that owns app state and the layer hooks. No change to app behavior.
- Removed dead code from the deck-layers module (debug render logging, an unreachable tooltip, and unused variables) and hoisted shared helpers/constants to module scope.

### 0.12.1
- Internal refactor: split the tissue image, cells, and transcripts layers out of the monolithic deck-layers component into self-contained hook modules, with no change to app behavior.
- Renamed component/UI files to PascalCase for consistency and fixed import casing so the build is correct on case-sensitive filesystems; removed the unused customViv module.

### 0.12.0
- Color cells by continuous (numeric) annotations with a viridis scale, a value-distribution histogram, and a full-width color-scale legend.
- Reworked the cell-type legend: per-row proportion bars sorted high→low, a palette-icon color picker, and collapsible hierarchical (level-1) parent groups.
- Added cell-type and transcript proportion (stacked) bars with hover details.
- Cell-polygon resolution now defaults to the dataset's cell count (high / medium / low), with a warning for high resolution on datasets over 1M cells.
- Moved layer controls into a gear-opened settings panel; added an eye-icon layer show/hide toggle and an animated "loading data…" indicator.
- Framed the minimap with a thin white border.

### 0.11.6
- Data prep: cell annotations now include all cellcharter `obs` columns (plus the celltypist labels), not just `cluster_cellcharter`.
- Data prep: per-cell UMAP coordinates are carried into the cells zarr (`obsm['X_umap']`).
- Data prep: celltypist `predicted_labels` is exposed as `CellTypist_labels`, and it and `cluster_cellcharter` are listed first in the app's annotation dropdown.
- Data prep: removed hard-coded `/home/workspace` paths; output now uses the absolute `-o`/`--output` path so the script runs anywhere.
- Data prep: fixed the bioformats2raw "unable to load library 'blosc'" error by pointing JNA at the conda env's lib.
- Data prep: HISE filterable metadata is only applied for `--uuids` runs (not local `-d` runs).
- Added a workflow diagram and expanded README docs for `prep_xenium_data.py`.

### 0.11.5
- Data prep: handle corrupt JPEG-2000 tiles in XOA morphology images by validating and excluding bad channels before merging.
- Data prep: new `--manifest <dir>` flag to regenerate only `tissue-set-manifest.json` from already-processed zarrs (no data conversion).
- Manifest tissueID is resolved from HISE (`file.batchID`) instead of the dataset uuid.
- HISE filterable metadata that is a list (e.g. multiple disease states) is split into separate filter chips in the app.
- Improved CLI help for `-m/--metadata`, listing the queryable HISE fields.
- Image downloads are named with the tissueID, species, platform, and tissue type.

### 0.11.4
- Help drawer now shows context-specific content: gallery guidance on the multi-tissue landing page and layer guidance in the tissue viewer.
- Multi-tissue landing page: filters moved to a vertical left "Filters" sidebar with wrapping chips, and tissue cards to the right.
- Refactored the multi-tissue landing page into its own component.
- Header uses the Allen font and a consistent dark color in both light and dark mode.
- Fixed gene panel dataset config handling.

### 0.11.3
- Rebrand to the Allen Institute font across the app, including image exports.
- Image export now uses the new Allen logo.
- Tissue cards now display any field from `filterableMetadata`; added `filterableMetadata` to the data pipeline.
- Support Xenium Onboard Analysis (XOA) v3/v4 OME-TIFF differences.
- More consistent overview minimap sizing across image aspect ratios.
- Improved dynamic zoom/scale-bar legend (mm/μm/nm units).
- Refactored the size legend into its own component.
- Fixed zattrs, thumbnail, PNG, and logo path issues.
- Header cleanup, gene info fix, and TypeScript error cleanups.

### 0.11.2
- Size legend fixes

### 0.11.1
- Replace zarr.js with zarrita
- Updates for rebrand

### 0.11.0
- Add support for multiple datasets (by adding the UUID to the dataset configuration).   
- Store app state components based on data set uuid to enable saved state between data set changes.  
- Add OME-Zarr support for tissue images. 
- One Zarr to rule them all.

### 0.10.0
- Added working blended heatmap for paired transcripts.  
- Updated image download to include legends

### 0.9.3
- Overhaul code to get data, convert, and deploy app
 
### 0.9.2
- Dynamically update OME-Tiff layer ui and data based on config

### 0.9.1
- Data conversion script overhaul and updates to data_config.json

### 0.9.0
- Updates to deploy in HISE 

### 0.8.2
- Use HeatmapLayer for transcripts to address deckgl v9 issues with gridlayer. 

### 0.8.1
- Add dataset_config.json support

### 0.8.0
- Bun + Vite 

### 0.7.0
- Big polygon performance improvements, including worker 
- Removed (almost) all usage of any type and //@ts-ignore 

### 0.6.0
- Added transcript downsampling, Q-score filtering, and worker processing.  
- Refactor transcripts layer component so it's easier to manage.

### 0.5.2
- Add ability to export current view to image. 

### 0.5.1
- Image
    - Performance updates to detecting viewState changes and memoization.     
- Polygons
    - Allow resolution toggle that downsamples polygon vertices. 
    - Some better memoization strategies. 

### 0.5.06
- Image
    - Memoize `imageChannelProps` for better performance of image layer.     
- Polygons
    - Allow solid or outline polygons. 
    - Replaced `.slice()` with `.subarray()` to return typed array view. Reduces memory usage for polygons slightly. 
    - Other performance improvements.

### 0.5.05
- Transcripts  
    - Add colorbar legend for transcript density heatmap. 
    - Update heatmap colors so they pop more. 
    - Move transcript menu state to global to fix when selection is cleared on toggling to another data layer. 

### 0.5.04
- Style improvements 

### 0.5.03
- Include info from gene_panel.json in data set info tab. 
- Update data conversion nb to also grab gene_panel.json from HISE.
- Also pull some data set info from transcripts.zarr and display in data tab. 
- Display app version in app sidebar. 
- Add supported Xenium data versions and major version checks in app. 
- Improved help popup text. 

### 0.5.02
- Add microns size legend that updates with zoom level. 

### 0.5.01 
- Update README and fix npm issue. 

### 0.5.00
- Addinig initial working app which includes all basic features including:
    - Plot all 4 channels from Xenium OME-TIFF with individual channel controls. 
    - Plot cell segmentations as polygons with tooltip and additional info on click. 
    - Plot any number of individual transcripts as points in the plot. Plot a single transcript as a heatmap.  