# Converting data

## Overview and supported data

Data must be converted into a format that loads quickly in a browser from cloud storage. You
describe the input data in a config file (see below), and the conversion uses it.

Supported input data:

- 10x [Xenium](#xenium) (all panels)
- 10x Atera
- Leica [Cell DIVE](#cell-dive)

Other data that should also work:
Any multiplexed immunofluorescence image in a multiscale OME-Zarr format, as long as it comes
with a `tissue-set-manifest.json` that describes the data. You can check your OME-Zarr with the
<a href="https://ome.github.io/ome-ngff-validator/" target="_blank">OME-NGFF Validator</a>.


## Xenium

This section uses [spatialdata-io](https://spatialdata.scverse.org/projects/io/en/latest/) to
create a `SpatialData` Zarr store from a Xenium output folder. Use this code:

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


# The expression matrix must be in CSC format for the app to show per-cell expression quickly.
table = sdata.tables["table"]
table.X = table.X.tocsc()


sdata.write('/path/to/output.zarr')

```

Then run `prep` on the folder that contains `output.zarr` (not on `output.zarr` itself):

```
spacelab prep /path/to
```

The data is then ready to view in the app. See {doc}`manifest` to customize
`tissue-set-manifest.json`, for example to add details to the gallery card or set default colors
and image settings.

## Cell DIVE

For the best performance in the app, we recommend converting `.ome.tif` files to OME-Zarr.
