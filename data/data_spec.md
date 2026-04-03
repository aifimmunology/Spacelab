# Spatial Transcriptomics Viewer Data 

This document provides instructions for preparing Xenium data from HISE to view in the app, and also describes the structure of the data that is expected to be served by the backend.

## Convert data

1. Follow `get_data_for_spatial_viewer.ipynb` to get the data from HISE.

2. Download the data locally and untar it.

3. Set the `DATA_DIR` environment variable to the path of the directory containing the data.

```bash
export DATA_DIR=/path/to/data
```

4. Run the app locally:

```bash
bun run start
```


## Run a small test

To run a small test with Xenium data, in the AIFI internal account, run (this will take about 5 ):

```bash
python prep_xenium_data.py -u 0257fb54-962e-4bfe-a9d7-cda4e1552ecf -o xenium_pipeline_small_test/ 
```

This will create a `xenium_pipeline_small_test/` directory with the following structure:

```
xenium_pipeline_small_test/
├── dataset_config.json
├── gene_panel.json
├── morphology_focus_bioformats.ome.tif
├── cell_info.zarr
└── transformed_transcripts.zarr
```

Download this directory and set the environment variable `DATA_DIR` to the path of this directory.

```bash
export DATA_DIR=/path/to/xenium_pipeline_small_test
```

## Adding cell labels

```bash
python prep_xenium_data.py -d /data/dir/ -l cell_labels=cell_labels.csv --skip-tiff --skip-genes
```


## Data spec 

This app pulls data from the following sources:
- Dataset info:     
    - dataset_config.json
    - gene_panel.json
- Image layer: 
    - morphology_focus_bioformats.ome.tif
- Cell layer: 
    - cell_info.zarr
- Transcript layer: 
    transformed_transcripts.zarr

### Dataset info

### Image layer

The tissue image layer is a multi-resolution image file that is converted in the following way to work with Viv:

See: https://github.com/hms-dbmi/viv/blob/main/sites/docs/tutorial/README.md

```bash
conda activate /home/workspace/bioformats/
bioformats2raw ./morphology_focus_0000.ome.tif output.zarr --resolutions 6 --tile_width 256 --tile_height 256
raw2ometiff output.zarr ./morphology_focus_bioformats.ome.tif --compression uncompressed
```

### Cell layer

### Transcript layer