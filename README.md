# React + DeckGL visualization app for Xenium data
Visualize Xenium data in an interactive app using React, DeckGL, and Viv. 

![App screenshot](./home/workspace/public/xenium-viz-app-screenshot.png)

  

## Clone the repo

```
git clone https://github.com/aifimmunology/data-apps-vis.git
cd data-apps-vis/apps/spatial-react
```

## Get data
**Option 1**: For development or a quick test, simply run the following from a HISE IDE in the Internal account:
```bash
python ./data/prep_xenium_data.py -u 0257fb54-962e-4bfe-a9d7-cda4e1552ecf -o /home/workspace/xenium_pipeline_small_test/ 
```

**Option 2**: Follow `data/get_data_for_spatial_viewer.ipynb` to get the data from HISE and convert it. 

**Next:**       
Download the data locally and untar it.

## Fill out `dataset_config.json` and add to the data directory
It will still work if you don't fill this out, but it's recommended to do so. This will include additional information in the app's info tab, links, study information, etc. 

## Build Docker image  

```bash
docker build -t spatial-app .
```

```bash
docker run -e DATA_DIR=/spatial_data_dir -p 3000:3000 -v /path/to/data/dir:/spatial_data_dir spatial-app
```

The app and data will be running at `http://localhost:3000/`



## Versions   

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