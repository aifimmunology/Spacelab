# Data conversion tutorial

This tutorial converts a public 10x Genomics Xenium dataset and views it in SpaceLab.

The data are the Xenium Human Breast Gene Expression dataset, provided by [10x Genomics](https://www.10xgenomics.com/support/software/xenium-onboard-analysis/latest/resources/xenium-example-data#test-data-v2-0).

## 1. Install

```bash
pixi init spacelab-tutorial && cd spacelab-tutorial
pixi add python=3.12
pixi add --pypi spacelab spatialdata-io
```

## 2. Download the data

Download the Xenium output and unzip it:

```bash
curl -O https://cf.10xgenomics.com/samples/xenium/2.0.0/Xenium_V1_human_Breast_2fov/Xenium_V1_human_Breast_2fov_outs.zip
unzip Xenium_V1_human_Breast_2fov_outs.zip -d Xenium_V1_human_Breast_2fov_outs
```

## 3. Create a SpatialData Zarr

Save this as `convert.py` and run `pixi run python convert.py`:

```python
from spatialdata_io import xenium

sdata = xenium(
    "Xenium_V1_human_Breast_2fov_outs",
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
    image_models_kwargs={"chunks": (1, 1024, 1024), "scale_factors": (2, 2, 2, 2)},
)

# For optimal plotting of per-cell expression, the expression matrix must be in CSC format.
table = sdata.tables["table"]
table.X = table.X.tocsc()

sdata.write("Xenium_V1_human_Breast_2fov_outs.zarr")
```

## 4. Prepare for the app

```bash
pixi run spacelab prep .
```

`prep` takes the folder that contains your SpatialData stores, here the current one, and prepares
every store in it. It creates `tissue-set-manifest.json` next to
`Xenium_V1_human_Breast_2fov_outs.zarr`.

## 5. View

```bash
pixi run spacelab .
```

Open <http://localhost:3000/>.
