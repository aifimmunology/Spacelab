# Getting started

## Installation

SpaceLab is a Python package (`spacelab`) with the web app bundled in. It needs
Python 3.10+ and nothing else. Install it with whichever tool you use.

**uv** (recommended: runs in an isolated environment, nothing to manage)

```bash
uvx spacelab                 # run without installing
uv tool install spacelab     # or install the `spacelab` command permanently
```

**pip**

```bash
pip install spacelab
```

**conda / mamba** (spacelab is on PyPI, so install it with pip inside the env)

```bash
conda create -n spacelab python=3.12 pip
conda activate spacelab
pip install spacelab
```

**pixi** (as a PyPI dependency of a pixi project)

```bash
pixi init spacelab && cd spacelab
pixi add python
pixi add --pypi spacelab
pixi run spacelab /path/to/data_app_ready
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
