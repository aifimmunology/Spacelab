# Changelog

All notable changes to SpaceLab are documented in this file.

The version numbers track the **SpaceLab** app version (`package.json`).
Entries are added by the `bump-version` skill.

### 0.30.4
- `spacelab prep` now works after a plain `pip install` without uv: install its packages with `pip install 'spacelab[prep]'`. Without them it now says what to install instead of failing with "module not found".
- `spacelab prep` takes only the directory that contains your SpatialData stores. Pointed at a store itself, it stops and suggests the directory to use instead.
- `spacelab prep` shows a progress bar for each store, with a running timer for the current step.
- `spacelab prep` asks before rebuilding an existing `thumbnail.png`, `shapes.zarr` or `points.zarr`: answer `n` to keep them and only update the manifest. `--existing skip|overwrite` answers for every store.

### 0.30.3
- Cells: a new **Points** option under View as draws each cell as a dot at its center, with a Point size setting. Kept in share links.
- Docs: new gallery page screenshot, plus CI, PyPI and demo-link badges in the README.

### 0.30.2
- Gallery: a single tissue card, or a row of fewer cards than fit, is centered instead of sitting at the left.
- Gallery: a description too long for its card gets a "More" button that shows the full text in a pop-up.

### 0.30.1
- Expression gradient: a new sidebar tool under the lasso. Draw a line of up to 5 points on the tissue to chart one gene's per-cell expression along it, drawn beside the line. Set the band of cells in µm (up to 100) or cells (up to 10), the bin size, and the chart's colors, and download the results as CSV. Needs a dense or CSC expression matrix.
- Custom gene groups: make your own named gene groups in the Transcripts menu. They are kept in share links, saved views and presets.
- Gallery: side panels sit beside fixed-width cards with a steady search bar, and the drawer scrolls and pads correctly. Presets now restore the UMAP and warn when its gene is missing.
- Help menu entries for the lasso and expression gradient. Docs: a new Cells layer section, usage screenshots, and simpler wording throughout.
- Fixes: the Transcripts menu's group buttons, the default transcript point size, and publishing to PyPI (0.30.0 did not reach PyPI).

### 0.30.0
- Presets: save the displayed markers (optionally with contrast limits), cell annotation, genes and layer visibility under a name, then apply them to any tissue from the new Presets panel. Anything a tissue doesn't have is listed in a warning. Presets can also be reviewed and deleted from the gallery.
- Gene groups: the manifest's `geneGroups` appear as collapsible groups in the Transcripts and UMAP menus, each with a checkbox to turn all its genes on or off (including "Other genes"). The manifest's `channelGroups` add several image markers at once.
- Transcripts: optional "Scale density by abundance" for streamed points, smoother zoom transitions, and a setting to sort the genes dropdown by abundance. The menu is reorganized, with controls that stay in view and compact gene rows.
- Expression and Scores views: the Cells menu now says what is coloring the cells, keeps your annotation (Undo returns to it), and the Transcripts menu warns when the Cells layer is hidden. Saving, sharing or opening a view in Scores mode explains that gene scores must be recalculated.
- Lasso panel redesigned: a selection summary with its share of the tissue, and Cells / Genes / Density views that describe what they show. Cells without an annotation value are no longer counted.
- Cells and image layers: Solid / Outline moved to the Cells menu, color dots change colors consistently across markers, cell types and genes, "Clear all" for image markers, and the tile-loading indicator now shows on first load.
- Fixes: gamma is now restored from shared links and saved views, color pickers no longer open off screen, the page no longer overflows the window, and the manifest can hide the connect-data-source button (`allowCloudConnect`).

### 0.28.0
- UMAP plot: a pane beside (or above, on narrow screens) the tissue, colored by the cell annotation or a gene's expression, linked to the lasso selection, with its own point size and color-by controls in the sidebar.
- Secondary annotation: pick a second categorical column in the Cells layer to see its share inside each primary group, and open "View heatmap" for a plot of primary groups against secondary categories with a "Fraction of total" abundance chart and a PNG download.
- Cell type hierarchy is read from the tissue manifest, grouping finer annotation levels under their top-level parents in the legend.
- Lasso tool: area and outline-width settings, and clearer text.
- Tissue image layer: improved multiplexed-IF marker controls, and fixes so the manifest's active-channel and color settings are honored.
- Interface polish: subtler animations, restyled dropdowns and sidebar, clearer hidden-layer indicators with new visibility icons, better light mode and mobile layouts, and updated help text. The Data Info tab shows the SpatialData version.
- Data prep: legacy-to-SpatialData conversion scripts and v3 `shapes.zarr` support; fixed cell counts in `obs` for the prep step.

### 0.27.0
- New transcript store for SpatialData tissues (`points/<name>/points.zarr`): every transcript stored once in zoom levels with a spatial index, so the app loads only a gene's coarse sample plus the detail in view instead of whole genes. Point size scales with zoom, the "Max points on screen" budget is shared by the selected genes, and `?hlod=off` falls back to the parquet reader. See `docs/transcript-lod.md`.
- New `spacelab hlod build | verify | fixtures` commands (optional `hlod` extra) to build, check and read the store, with a Python reader for gene, level and region queries.
- Lasso tool: draw a region to select cells, copy or download their barcodes, and chart the selection's cell types (or a histogram for continuous annotations), transcript counts per gene, and a local expression heatmap. With the new store, lasso transcript counts are exact.
- Transcript point opacity slider (default 0.75), and transcript settings restyled to match the cells settings.
- Performance: the gene picker stays responsive on 10k-gene panels; image tile and transcript caches are capped by memory; cell outlines are triangulated in the background worker, so panning and changing cell opacity or colors no longer stall the view.
- Cells with no value in the selected annotation (e.g. filtered out in QC) are now hidden instead of grouped as "NA".
- Tissue cards and the Data Info tab count cells from the cell table, falling back to the outlines; bare counts are shortened (170057 → 170k).
- A tissue's manifest segmentation now opens by default, with the Xenium outlines listed last; tooltips wait 500 ms before showing; default cell opacity is 0.6; UI polish throughout.
- SpatialData tables written by newer anndata (nullable string columns) now load annotations and join cells correctly.
- Data prep: `spacelab prep` writes the new transcript store, handles newer anndata tables, and writes the card's cell count from the cell table, shortened.
- Data prep: the synthetic test fixture's SpatialData tissue carries the new transcript store, and a generator for a 1M-cell, 10,001-gene mock dataset was added for scale testing.

### 0.26.0
- Added PyPI publishing support for the `spacelab` package: docs, workflows, and bundling.
- Added support for SpatialData (scverse) datasets, with a performance patch.
- GeoJSON annotations can be converted to the polygon format with `scripts/geojson_to_flat_zarr.py` and added to a SpatialData object.
- Cleaned up the docs and README.
- Icon and UX improvements throughout the app for better clarity.

### 0.25.0
- Cells can now be rendered as a rasterized, view-based layer built from the interleaved polygon coordinate array: full vertex geometry is only drawn when zoomed in far enough, and cell loading starts after the tissue image loads for a faster first view.
- Added H&E support: post-Xenium H&E images can be shown alongside the Xenium channels and grouped in the UI, with fixes for polygon subsetting when cells don't have 25 vertices and for newer Xenium output polygon formats.
- New cloud bucket data source: point the app at a bucket link to load tissues, switch data sources from the UI, and share or restore saved views that use bucket data.
- Landing page UI/UX improvements for mobile on top of the tissue search and pagination.
- Testing and CI: unit tests (Vitest), Playwright end-to-end tests against the production image with a synthetic fixture, server and Python (pytest) test suites, Biome + ruff lint/format gates, and a CI workflow on pull requests; lint and typecheck also run on commit.
- Restructured the repo to a standard root layout (the app no longer lives under `home/workspace`), split `components/` so menus are separate from data handling, and added open-source community and contributor docs plus a Sphinx docs site.
- Fixed a severe render-loop performance regression caused by rewritten hook dependency arrays.
- Removed the unused `dataset_config.json` and `data-convert-config.json` files and all references to them.
- Data prep: the config JSON consumed by `convert_tissue.py` is now the only conversion path (the HISE-by-UUID route, the GCS/ledger batch route and the `hisepy` dependency were removed), `morphology_focus.ome.tif` is accepted at the run root, and a new `spatial-config` skill builds the conversion config.
- Data prep: `dev/end-to-end-test.py` gained a `--stress-test` flag for a fast deploy.

### 0.24.0
- Landing page: replaced the welcome message with a type-to-search box that matches any manifest field (label, description, metadata keys and values, cell count, sample info) and paginated the tissue cards at 25 per page, so a set with hundreds of tissues no longer requests every thumbnail at once. Search and the metadata filter chips both apply to the whole tissue set, not the visible page. Page size can be deep-linked with `?tissuePageSize=` (max 200), and thumbnails now load lazily.
- Contrast limit defaults (min, max, default low, default high) can now be read from `tissue-set-manifest.json` so they can be hand-edited per channel; the OME-Zarr attributes remain the fallback when no custom values are present. OME-Zarr channel indexing is also more robust.
- Fixed share links exposing the internal proxy URL when an app is made public, and reworked the share dialog UI/UX (header, saved-view cards, copy-link flow) with a guard against phishing-style share URLs.
- Reduced tissue thumbnail resolution to shrink the landing-page payload for tissue sets with many tissues.
- Fixed saved views loading into the multi-tissue landing page from outside the current tissue manifest; "clear all" now only affects the current manifest.
- Data prep: new multi-tissue batch conversion pipeline with TIFF image alignment support. `batch_pipeline` drives the unchanged `prep_xenium_data.py`; single-tissue runs (NOVA, Xenium) still call `prep_xenium_data.py` directly.
- Data prep: importable function to patch an existing cells Zarr with a new categorical or continuous obs column without re-running the full conversion.
- Data prep: added `dev/end-to-end-test.py` — a single no-argument command runs a full two-tissue batch conversion, uploads the converted data, and deploys the app.

### 0.23.2
- Added automated GitHub release workflow that tags and publishes releases when version bumps reach `main`.
- Added a GitHub Actions workflow to validate the Nova data Docker build on PRs.

### 0.23.1
- Added a git action that runs a Docker build mirroring HISE deployment to catch build errors before PR merge.
- Updated local dev workflow to skip the Docker build on each file change for faster iteration.
- Docs: moved change history from README into CHANGELOG; removed references to the old spatial-react name; updated README screenshots to show multi- and single-tissue views side by side.

### 0.23.0
- Custom colors can now be specified in the manifest for both categorical cell annotations and continuous data (custom color scales).
- Manifest can specify which observation columns to keep and whether each is continuous or categorical.
- Added an "additional info" section to the manifest, surfaced in the Data Info tab.
- Generalized the manifest `tissueID` field to `majorLabel`.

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
