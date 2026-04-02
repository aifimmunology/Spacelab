# React + DeckGL visualization app for Xenium data
Visualize Xenium data in an interactive app using React, DeckGL, and Viv. 

![App screenshot](./public/xenium-viz-app-screenshot.png)



## Get things set up

Install node from: https://nodejs.org/

Optional: Update `npm` with: `npm install -g npm`      

## Clone the repo

```
git clone https://github.com/aifimmunology/data-apps-vis.git
```

```
cd apps/spatial-react
```

## Install app dependencies   

```
npm install
```

## Convert data
Use `data/prep_xenium_data_for_viz.ipynb` to get Xenium data from HISE by Batch ID and convert everything so that it works with the app. When finished, download the entire Xenium directory locally to run with the app.   

## Fill out `dataset_config.json` and add to DATA_DIR
It will still work if you don't fill this out, but it's recommended to do so. This will include additional information in the app's info tab, links, study information, etc. 

## Set the data path
Update `server/server.js` to point to the data directory that was generated in the previous step. 

Run the data server with:
``` 
cd server
```

```
node server.js
```

The app will look for the data at `http://localhost:8000/`.

## Run the app
```
cd ../
```

```
npm start
```

The app will be running on `http://localhost:3000/`.


## Versions   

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