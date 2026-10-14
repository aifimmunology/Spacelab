# Converting data

## Overview and supported data
Data must be converted into a format that is performant for cloud-backed browser web applications. 
Data conversion is accomplished with a config file that describes the input data (more below).

Supported input data: 
- 10x [Xenium](#xenium) (all panels)
- 10x Atera 
- Leica [Cell DIVE](#cell-dive)

Flexible support:
Any multiplexed immunofluorescence imaging in a multiscaled OME-Zarr format should also work,
as long as it also gets a `tissue-set-manifest.json` to describe the data. You can validate your
OME-Zarr with the <a href="https://ome.github.io/ome-ngff-validator/" target="_blank">OME-NGFF Validator tool</a>. 


## Xenium

This section uses [spatialdata-io](https://spatialdata.scverse.org/projects/io/en/latest/) to create a 
`SpatialData` Zarr store from a Xenium output directory. Use this code:

```
from spatialdata_io import xenium

sdata = xenium(
    "/path/to/xenium output",
    cells_table=True,       
    cells_boundaries=True,
    cells_as_circles=False,     
    transcripts=True,
    morphology_focus=True,  
    nucleus_boundaries=False,
    cells_labels=False,
    nucleus_labels=False,
    morphology_mip=False,
    aligned_images=False,
    image_models_kwargs={"chunks": (1, 1024, 1024), "scale_factors": (2, 2, 2, 2)}
)


# For optimal plotting of per-cell expression, the expression matrix must be in CSC format. 
table = sdata.tables["table"]
table.X = table.X.tocsc()


sdata.write('/path/to/output.zarr')

```

Next, run:
```
spacelab prep /path/to/output.zarr
```

The data will then be ready to view in the app. See {doc}`manifest` for info on customizing `tissue-set-manifest.json` 
to add info to the gallery card, set default colors, default mIF settings, and much more. 

## Cell DIVE
For optimal performance in the app it is recomment to convert `.ome.tif` files to OME-Zarr. 



