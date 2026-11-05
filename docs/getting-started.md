# Getting started

## Installation

Spacelab needs Python 3.10+.

```bash
pip install spacelab
```

## Run the app

Point `spacelab` to a directory with data and `tissue-set-manifest.json`, or run it from inside one:

```bash
spacelab /path/to/data
```

The app is served at <http://localhost:3000/> and opens in your browser. Run
`spacelab` in a directory without a manifest to connect to data in cloud storage
(Google Cloud Storage or Amazon S3) from the app instead. To stop users connecting their own
cloud data to a deployment, set [`allowCloudConnect`](manifest.md#deployment-options) to `false` in its
manifest.

| Option | Default | |
| --- | --- | --- |
| `--port` | `3000` | Port to serve on |
| `--host` | `127.0.0.1` | Interface to bind; `0.0.0.0` exposes it on your network |
| `--no-browser` | off | Don't open a browser tab |

## Prepare a `SpatialData` Zarr

The app can read <a href="https://spatialdata.scverse.org" target="_blank" rel="noopener noreferrer">SpatialData</a> 
Zarr stores without additional processing but this is not recommended as performance will 
be sluggish for even modest tissues. 

To optimize a `SpatialData` Zarr for the app, simply run
```bash
spacelab prep SpatialData.zarr
```

Or for a batch run, point `spacelab` to a directory of multiple `SpatialData` Zarr stores:
```bash
spacelab prep /path/to/many/zarrs
```

This command does four things:
- Adds `thumbnail.png` to `images/`. It is created from `images/morphology_focus` and serves as a 
  lightweight image to display in the gallery page. 
- Adds `shapes.zarr` to `shapes/cell_boundaries`. This is simply another representation of `shapes.parquet`
  that is optimized for this app. 
- Adds `points.zarr` to `points/transcripts`. This holds the same transcripts as `points.parquet`, sorted
  so the app can stream just the ones in view. See {doc}`transcript-lod`.
- Creates `tissue-set-manifest.json` in the same directory as `SpatialData.zarr`. This file serves 
  as the manifest which tells that app what tisssues belong in the gallery view and also allows users 
  to make per-tissue customizations to the app. See the {doc}`manifest` section for more info. 

Note:
`images/morphology_focus` must be a multiscaled pyramidal OME-Zarr. The performance of the app can also 
be significally affected by the chosen tile size. See {doc}`converting-data` for recommendations on 
ensuring the data are in the best format for this app. 
