# Getting started

## Installation

SpaceLab needs Python 3.10+.

```bash
pip install spacelab
```

## Run the app

Point `spacelab` at a converted `*_app_ready` directory (one containing
`tissue-set-manifest.json`), or run it from inside one:

```bash
spacelab /path/to/data_app_ready
```

The app is served at <http://localhost:3000/> and opens in your browser. Run
`spacelab` in a directory without a manifest to connect to data in cloud storage
(Google Cloud Storage or Amazon S3) from the app instead.

| Option | Default | |
| --- | --- | --- |
| `--port` | `3000` | Port to serve on |
| `--host` | `127.0.0.1` | Interface to bind; `0.0.0.0` exposes it on your network |
| `--no-browser` | off | Don't open a browser tab |

## Prepare a SpatialData store

The app reads [SpatialData](https://spatialdata.scverse.org) stores
(`<uuid>-spatial-viz.zarr`, manifest `"dataSourceType": "spatialData"`) without
conversion, but cell outlines and transcripts are slow to read in the browser.
`spacelab prep` adds fast-loading sidecars (a thumbnail, `shapes/<shapes>/shapes.zarr`
and `points/<points>/points.zarr`) next to the SpatialData files and leaves those
files untouched:

```bash
spacelab prep SpatialData.zarr
```

It also checks that the image is a multiscale pyramid and that the expression
matrix is dense or CSC, and reports what it wrote. With
[uv](https://docs.astral.sh/uv/) installed, its dependencies (zarr 3, shapely,
pyarrow, …) are fetched automatically; otherwise install them into the same
Python first.

| Option | Default | |
| --- | --- | --- |
| `--image` | `morphology_focus` | `images/<name>` to check and thumbnail |
| `--shapes` | first in sorted order | `shapes/<name>` holding the cell outlines |
| `--points` | first in sorted order | `points/<name>` holding the transcripts |
| `--table` | first | `tables/<name>` annotating the cells |

See {doc}`converting-data` to prepare your data to view in the app.
