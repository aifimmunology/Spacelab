# Getting started

## Installation

Spacelab needs Python 3.10 or later. `spacelab prep` needs Python 3.11 or later.

```bash
pip install spacelab
```

`spacelab prep` needs extra packages (NumPy, PyArrow, Zarr 3, Shapely, Pillow). Install them
with the `prep` extra:

```bash
pip install 'spacelab[prep]'
```

If <a href="https://docs.astral.sh/uv/" target="_blank" rel="noopener noreferrer">uv</a> is
installed, you can skip this: `spacelab prep` runs through uv, which fetches the packages itself.

## Run the app

Point `spacelab` to a folder with data and a `tissue-set-manifest.json`, or run it from inside
that folder:

```bash
spacelab /path/to/data
```

The app runs at <http://localhost:3000/> and opens in your browser. If you run `spacelab` in a
folder without a manifest, you can connect to data in cloud storage (Google Cloud Storage or
Amazon S3) from the app instead. To stop users from connecting their own cloud data to a
deployment, set [`allowCloudConnect`](manifest.md#deployment-options) to `false` in its manifest.

| Option | Default | |
| --- | --- | --- |
| `--port` | `3000` | Port to serve on |
| `--host` | `127.0.0.1` | Network address to listen on. `0.0.0.0` makes it reachable from your network. |
| `--no-browser` | off | Don't open a browser tab |

## Prepare a `SpatialData` Zarr

The app can read <a href="https://spatialdata.scverse.org" target="_blank" rel="noopener noreferrer">SpatialData</a>
Zarr stores as they are, but we don't recommend it: the app will be slow even for small tissues.

To prepare `SpatialData` Zarr stores for the app, point `spacelab prep` to the folder that
contains them, not to a store itself:

```bash
spacelab prep /path/to/folder
```

It prepares every `SpatialData` Zarr store in the folder and shows a progress bar for each one.
`tissue-set-manifest.json` is written to the same folder, so serve that folder afterwards:
`spacelab /path/to/folder`.

For each store, this command does four things:

- Adds `thumbnail.png` to `images/`. It is made from the first image in `images/` (or pass `--image <name>`; the
  manifest's `spatialDataElements` can also name one) and is a small
  image shown on the gallery page.
- Adds `shapes.zarr` to `shapes/cell_boundaries`. This is another copy of `shapes.parquet`,
  stored in a format the app reads faster.
- Adds `points.zarr` to `points/transcripts`. This holds the same transcripts as
  `points.parquet`, sorted so the app can load only the ones in view. See {doc}`transcript-lod`.
- Creates `tissue-set-manifest.json` in the same folder as `SpatialData.zarr`. This file tells
  the app which tissues to show in the gallery, and lets you customize each tissue. See
  {doc}`manifest` for details.

If you run `prep` again on a store that already has `thumbnail.png`, `shapes.zarr` or
`points.zarr`, it asks whether you want to reprocess and overwrite them. Press Enter or `y` to
build them again, or `n` to keep them and only update the manifest. Building `points.zarr` can take a long time
for large tissues. To answer once for every store, as in a batch run, pass `--existing skip` or
`--existing overwrite`.

The image must be a multiscale (pyramidal) OME-Zarr. The image tile size can
also have a large effect on performance. See {doc}`converting-data` for how to get your data
into the best format for the app.
