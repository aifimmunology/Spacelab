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
cd /path/to/data_app_ready && spacelab
```

The app is served at <http://localhost:3000/> and opens in your browser. Run
`spacelab` in a directory without a manifest to connect to data in cloud storage
(Google Cloud Storage or Amazon S3) from the app instead.

| Option | Default | |
| --- | --- | --- |
| `--port` | `3000` | Port to serve on |
| `--host` | `127.0.0.1` | Interface to bind; `0.0.0.0` exposes it on your network |
| `--no-browser` | off | Don't open a browser tab |

See {doc}`converting-data` to prepare your data to view in the app.
