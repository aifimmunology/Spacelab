# docker build -t convert-tissue -f batch_pipeline/Dockerfile .
#
# docker run --rm \
#   -v /Users/christian.lafrance/testing-grounds/test-convert-skill:/data \
#   convert-tissue \
#   --jobs /data/convert_config.json -o /data/out
#
# Config paths are resolved relative to the container's cwd (/data), so a
# config written with paths relative to the mounted data directory works
# unchanged. Use --dry-run first to check the resolved tissues/rounds before
# committing to a real (tens-of-minutes-per-tissue) run.

FROM python:3.13-slim

# build-essential is needed because numcodecs==0.15.1 has no prebuilt wheel
# for aarch64 (Apple Silicon Docker Desktop) on this Python version and
# compiles its C extensions (blosc) from source.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    build-essential \
    && rm -rf /var/lib/apt/lists/*

# zarr pinned to v2: the in-browser readers (viv, zarrita) can't open the
# zarr.json metadata zarr 3 writes. numcodecs pinned to the last release that
# still exports cbuffer_sizes/cbuffer_metainfo from numcodecs.blosc, which
# zarr 2.13.6 imports and numcodecs>=0.16 removed.
# tifffile pinned to the last release whose TiffPageSeries.aszarr() still
# targets zarr 2 (tifffile>=2025.5.21 requires zarr>=3 and raises
# "zarr 2.13.6 < 3 is not supported" the moment merge_post_xenium.py reads a
# round's pyramid via aszarr()).
# pandas pinned below 3: with pyarrow installed (needed for transcripts.parquet),
# pandas>=3 defaults string columns to ArrowStringArray, which this anndata
# has no zarr writer for ("No method registered for writing
# <class 'pandas.arrays.ArrowStringArray'>") and fails writing any obs/var
# string column.
# imagecodecs is needed for tifffile to decode JPEG2000/other exotic
# compressions some scanner-exported OME-TIFFs (e.g. H&E rounds) use.
RUN pip install --no-cache-dir \
    "numpy==2.2.6" \
    "scipy==1.16.0" \
    "scanpy==1.11.5" \
    "tifffile==2025.5.10" \
    "imagecodecs" \
    "zarr==2.13.6" \
    "numcodecs==0.15.1" \
    "pandas<3" \
    "pyarrow" \
    "requests" \
    "h5py" \
    "Pillow"

WORKDIR /app
# convert_tissue.py locates prep_xenium_data.py and merge_post_xenium.py via
# paths relative to its own location, so this layout (data/ next to
# batch_pipeline/) has to be preserved.
COPY data/prep_xenium_data.py data/xenium_utils.py data/make_classic_inputs.py ./data/
COPY batch_pipeline/convert_tissue.py batch_pipeline/merge_post_xenium.py ./batch_pipeline/

WORKDIR /data
ENTRYPOINT ["python", "/app/batch_pipeline/convert_tissue.py"]
