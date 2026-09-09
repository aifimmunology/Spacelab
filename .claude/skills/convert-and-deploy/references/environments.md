# Where conversion runs

Two environments. `scripts/check_prep_env.py` decides which one is available;
this file explains what each can do and how to get it.

| | Docker prep image | Current Python env |
|---|---|---|
| Xenium/Atera from local dirs or tars | yes | yes, if checker says READY |
| CellDIVE (`prep_cell_dive_data.py`) | no (not in the image) | yes |
| Batch pipeline (`batch_pipeline/`) | no (not in the image) | yes, plus `h5py`/`scipy` |

## 1. Docker prep image — `data/Dockerfile`

The zero-setup path for a user who has no Python stack.

```bash
docker build -t prep-xenium data/
docker run --rm -v /host/data:/data prep-xenium \
  -d /data/output-XETG…__TIS10744-002-005__… -o /data/spatial-data
```

Contents: `google/cloud-sdk` base + Miniconda, a `prep` env on **Python 3.13**
with `bioformats2raw==0.9.4` from the `ome` channel, and pip-pinned
`numpy 2.2.6`, `scipy 1.16.0`, `scanpy 1.11.5`, `ome-types 0.6.3`,
`tifffile 2026.3.3`, `zarr 2.13.6`, `numcodecs 0.15.1`, `opencv-python`,
`imagecodecs`, `dask[array]`, `pandas`, `pyarrow`, `requests`, `Pillow`. Only
`prep_xenium_data.py`, `xenium_utils.py`, `omeconvert.py`, and `entrypoint.sh`
are copied in.

Entrypoint contract (`data/entrypoint.sh`):

- **With arguments** → forwarded verbatim to `prep_xenium_data.py`. Mount a
  host directory and use container paths for both `-d` and `-o`.
- **With no arguments** → processes every entry in `INPUT_DIR` (default
  `/home/workspace/input`) with a bare `-d <inputs> -o /tmp/prep-work/out`,
  then copies the app-ready result into `OUTPUT_DIR` (default
  `/home/workspace/output`). Both are container paths that must be mounted from
  the host, or the output vanishes with the container. In this mode there is no
  way to pass `-t`, `-a`, `-l`, or `-m`.

Two platform notes:

- The image is pinned to `linux/amd64` (the `ome` channel ships
  `bioformats2raw` for linux-64 only). On Apple Silicon it runs under emulation:
  correct, but several times slower. Warn before a large run.
- `docker run` gets a modest default memory allocation on Docker Desktop. Image
  conversion for a full Xenium tissue is memory-hungry; if the container is
  killed with exit code 137, raise Docker's memory limit.

Smoke-test the image without data:

```bash
docker run --rm prep-xenium --test
```

## 2. Current Python environment

`scripts/check_prep_env.py` verifies imports, the load-bearing pins, and
`bioformats2raw`. `python data/prep_xenium_data.py --test` is the confirmation.

Load-bearing constraints — these are not style preferences:

- **`zarr` 2.x.** The prep scripts and the app's readers are zarr v2. Zarr 3
  writes `zarr.json` stores that `viv` cannot read.
- **`numcodecs < 0.16`** (0.15.1 is the pin). `zarr` 2.13.6 imports
  `cbuffer_sizes` / `cbuffer_metainfo` from `numcodecs.blosc`, which numcodecs
  0.16 removed. The checker tests that import directly.
- **Python ≤ 3.13.** The pinned numpy/numcodecs have no cp314 wheels, so 3.14
  falls back to source builds.
- **`bioformats2raw` 0.9.4 installed inside a conda env.** `prep_xenium_data.py`
  invokes it with
  `JAVA_OPTS=-Djna.library.path=$(dirname $(dirname $(command -v bioformats2raw)))/lib`
  — it expects the native blosc library to sit in `<env>/lib`, a sibling of the
  executable's `bin`. A `bioformats2raw` installed some other way (Homebrew, a
  bare unzip) resolves but then fails on blosc-compressed chunks. Install it from
  the `ome` conda channel into the same env as the Python packages.
- `opencv-python` needs `libgl1` + `libglib2.0-0` present on Linux hosts.

Building a fresh local env — mirror the Dockerfile rather than the exported
`environment.yml`:

```bash
conda create -y -n spatial-prep --override-channels -c conda-forge -c ome \
  python=3.13 bioformats2raw=0.9.4
conda activate spatial-prep
pip install "numpy==2.2.6" "scipy==1.16.0" "scanpy==1.11.5" "ome-types==0.6.3" \
  "tifffile==2026.3.3" "zarr==2.13.6" "numcodecs==0.15.1" opencv-python \
  imagecodecs "dask[array]" pandas pyarrow requests Pillow
# batch pipeline additionally:
pip install h5py
```

`--override-channels` is deliberate: Anaconda's default channels now require
interactive Terms-of-Service acceptance and will hang a non-interactive install.

Do not install any of this into a user's environment unprompted — offer the
Docker image first.

## What `uv` covers

The repo's `pyproject.toml` dev group (`uv run --group dev pytest`) installs
`pytest`, `ruff`, `numpy`, `zarr<3`, `pandas`, `h5py`, `tifffile`, `pillow` — the
Python **tests** and fixture generator. It has no `scanpy` and no
`bioformats2raw`, so it cannot run conversion. Don't mistake a green `uv run
pytest` for a working prep environment.
