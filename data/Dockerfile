
# docker build -t prep-xenium /Users/christian.lafrance/projects/data-apps-vis/apps/spatial-data-explorer/data

# docker run --rm \
#   -v /Users/christian.lafrance/testing-grounds:/data \
#   prep-xenium \
#   -d /data/spatial-data/output-XETG00517__0076430__TIS10744-002-005__20251204__221218.tar \
#   -o /data/spatial-data

# -u/--uuids, -o/--output, -t/--tissue-ids, -d/--dirs,
# -c/--cellcharter, -l/--cell-labels, -g/--gene-panel, -i/--ome-tiff-image,
# -m/--metadata, --skip-tiff-processing, --cell-levels, --manifest, --test).



# The OME conda channel ships bioformats2raw for linux-64 only, so pin the
# platform (the base image is amd64-only anyway; on arm64 hosts this runs under
# emulation).
FROM --platform=linux/amd64 google/cloud-sdk:527.0.0-stable

# System libs needed by opencv-python (cv2) at import time, plus curl to fetch
# the Miniconda installer below.
RUN apt-get update && apt-get install -y --no-install-recommends \
        libgl1 \
        libglib2.0-0 \
        ca-certificates \
        curl \
    && rm -rf /var/lib/apt/lists/*

# The google/cloud-sdk base has no conda, so install Miniconda and put it first
# on PATH. bioformats2raw and the rest of the Python stack then live in this
# single conda env (its <conda>/lib also holds the native blosc lib that the
# script's JNA path expects).
ENV CONDA_DIR=/opt/conda
RUN curl -fsSL https://repo.anaconda.com/miniconda/Miniconda3-latest-Linux-x86_64.sh -o /tmp/miniconda.sh \
    && bash /tmp/miniconda.sh -b -p "$CONDA_DIR" \
    && rm /tmp/miniconda.sh
ENV PATH="$CONDA_DIR/bin:$PATH"

# bioformats2raw (==0.9.4, critical) + its JDK from the OME conda channel.
# --override-channels avoids Anaconda's default channels (pkgs/main, pkgs/r),
# which now require interactive Terms-of-Service acceptance; conda-forge + ome
# supply everything (bioformats2raw, the JDK, and the native blosc lib).
RUN conda install -y --override-channels -c conda-forge -c ome bioformats2raw=0.9.4 \
    && conda clean -afy

# Python dependencies. Critical pins are flagged in the user spec; the rest are
# transitive runtime imports used by prep_xenium_data.py / omeconvert.py.
# numcodecs is pinned because zarr 2.13.6 imports cbuffer_sizes/cbuffer_metainfo
# from numcodecs.blosc, which numcodecs >=0.16 removed; 0.15.1 is the newest that
# still exports them and ships a cp313 wheel.
RUN pip install --no-cache-dir \
        "numpy==2.2.6" \
        "scipy==1.16.0" \
        "scanpy==1.11.5" \
        "ome-types==0.6.3" \
        "tifffile==2026.3.3" \
        "zarr==2.13.6" \
        "opencv-python" \
        "imagecodecs" \
        "numcodecs==0.15.1" \
        "dask[array]" \
        "pandas" \
        "pyarrow" \
        "requests" \
        "Pillow"

WORKDIR /app

# omeconvert.py is invoked as `python omeconvert.py ...` from the working dir,
# so both scripts must live together in WORKDIR.
COPY prep_xenium_data.py omeconvert.py ./

# Pass all CLI args straight through to the script.
ENTRYPOINT ["python", "prep_xenium_data.py"]
CMD ["--help"]
