#!/usr/bin/env python3
"""Convert a GeoJSON cell segmentation (e.g. Baysor) to the app's flat polygon zarr group.

Why: a deployed proxy can refuse to serve a single large file, and a 1M-cell GeoJSON is
hundreds of MB. The flat group is chunked, binary, and loads through the same path as the
default Xenium outlines (including hover tooltips).

Layout written (list the group's name under the manifest's "segmentations"):

    <out>/
      .zgroup
      .zattrs              {"polygon_offset": 2 * stride}      floats per cell
      polygon_vertices/    float32, length = n_cells * polygon_offset

Every cell gets the same number of vertices (`stride`), like the app expects. Shorter rings
are padded by repeating their closing vertex; longer ones are resampled evenly, keeping the
first and closing vertex (the same rule as src/spatialdata/wkbPolygons.ts). The stride is
the --percentile of ring lengths, capped at --max-vertices, so a few 150-vertex outliers
don't make every cell pay for them; those outliers lose boundary detail.

Cell i of the output is feature i of the input, so the output lines up with the obs rows
exactly when the GeoJSON does. Coordinates are copied as is (the app applies the tissue's
affine on load, same as for the GeoJSON).

    uv run --group dev python scripts/geojson_to_flat_zarr.py \\
        TIS.zarr/cells/uns/baysor-cell-polygons.geojson
    # -> TIS.zarr/cells/uns/baysor-cell-polygons/   ("path": "baysor-cell-polygons")
"""

import argparse
import json
import shutil
import sys
import time
from pathlib import Path

import numpy as np
import zarr
from numcodecs import Blosc

MIN_VERTICES = 4  # a closed triangle
CELLS_PER_CHUNK = 16384  # ~6 MB raw per chunk at a 50-vertex stride, well under proxy limits


def load_rings(path: Path) -> tuple[list[np.ndarray | None], int]:
    """Closed outer ring of every feature as an (n, 2) float64 array (None for no geometry).

    Accepts a GeometryCollection or a FeatureCollection of Polygons. Returns the rings and
    the number of null geometries.
    """
    with open(path) as f:
        doc = json.load(f)
    if "features" in doc:
        geometries = [feat.get("geometry") for feat in doc["features"]]
    elif "geometries" in doc:
        geometries = doc["geometries"]
    else:
        raise ValueError("expected a FeatureCollection or a GeometryCollection")

    rings: list[np.ndarray | None] = []
    n_null = 0
    for i, geom in enumerate(geometries):
        if geom is None:
            rings.append(None)
            n_null += 1
            continue
        if geom.get("type") != "Polygon":
            raise ValueError(
                f"geometry {i} is a {geom.get('type')}; only Polygon is supported "
                "(one outline per cell keeps the output aligned with the obs rows)"
            )
        outer = np.asarray(geom["coordinates"][0], dtype=np.float64)[:, :2]
        if len(outer) == 0:
            rings.append(None)
            n_null += 1
            continue
        if not np.array_equal(outer[0], outer[-1]):
            outer = np.vstack([outer, outer[:1]])
        rings.append(outer)
    return rings, n_null


def choose_stride(lengths: np.ndarray, percentile: float, max_vertices: int) -> int:
    if len(lengths) == 0:
        return MIN_VERTICES
    wanted = int(np.ceil(np.percentile(lengths, percentile)))
    return int(min(max(wanted, MIN_VERTICES), max_vertices))


def resample_indices(lengths: np.ndarray, stride: int) -> np.ndarray:
    """(n, stride) source-vertex index per output slot, for rings of the given lengths."""
    k = np.arange(stride)[None, :]
    last = (lengths - 1)[:, None]
    # Evenly spaced, first and closing vertex kept. For a ring that fits, k itself is
    # the source and the slots past the end repeat the closing vertex.
    spaced = np.floor(k * last / (stride - 1) + 0.5).astype(np.int64)
    fits = (lengths <= stride)[:, None]
    return np.where(fits, np.minimum(k, last), spaced)


def flatten_chunk(rings: list[np.ndarray | None], stride: int) -> np.ndarray:
    """(n, stride, 2) float32 for a slice of cells."""
    out = np.full((len(rings), stride, 2), np.nan, dtype=np.float32)
    present = [i for i, r in enumerate(rings) if r is not None]
    if not present:
        return out
    lengths = np.array([len(rings[i]) for i in present], dtype=np.int64)
    starts = np.concatenate([[0], np.cumsum(lengths)[:-1]])
    coords = np.concatenate([rings[i] for i in present])
    idx = starts[:, None] + resample_indices(lengths, stride)
    out[present] = coords[idx].astype(np.float32)
    return out


def write_group(out: Path, rings: list[np.ndarray | None], stride: int) -> None:
    polygon_offset = stride * 2
    root = zarr.open_group(str(out), mode="w")
    root.attrs["polygon_offset"] = polygon_offset
    arr = root.create_dataset(
        "polygon_vertices",
        shape=(len(rings) * polygon_offset,),
        dtype="<f4",
        chunks=(CELLS_PER_CHUNK * polygon_offset,),
        compressor=Blosc(cname="lz4", clevel=5, shuffle=Blosc.SHUFFLE),  # as the default outlines
        fill_value=0.0,
    )
    for lo in range(0, len(rings), CELLS_PER_CHUNK):
        chunk = flatten_chunk(rings[lo : lo + CELLS_PER_CHUNK], stride)
        arr[lo * polygon_offset : lo * polygon_offset + chunk.size] = chunk.reshape(-1)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("geojson", type=Path)
    ap.add_argument(
        "out",
        type=Path,
        nargs="?",
        help="group directory to create (default: the input path without .geojson)",
    )
    ap.add_argument(
        "--percentile",
        type=float,
        default=99.0,
        help="stride covers this percentile of ring lengths (default 99; 100 = the longest ring)",
    )
    ap.add_argument(
        "--max-vertices",
        type=int,
        default=64,
        help="upper bound on the stride, as in the app's SpatialData loader (default 64)",
    )
    ap.add_argument("--force", action="store_true", help="replace an existing output group")
    args = ap.parse_args()

    out = args.out or args.geojson.with_suffix("")
    if out.exists():
        if not args.force:
            print(f"{out} exists; pass --force to replace it", file=sys.stderr)
            return 1
        shutil.rmtree(out)

    t0 = time.time()
    rings, n_null = load_rings(args.geojson)
    lengths = np.array([len(r) for r in rings if r is not None], dtype=np.int64)
    stride = choose_stride(lengths, args.percentile, args.max_vertices)
    n = len(rings)
    n_cut = int((lengths > stride).sum())
    print(f"{n} cells ({n_null} without geometry), read in {time.time() - t0:.1f}s")
    if len(lengths):
        print(
            f"ring length (closed): min {lengths.min()}, median {int(np.median(lengths))}, "
            f"max {lengths.max()}"
        )
    print(
        f"stride {stride} vertices ({stride * 2} floats/cell, "
        f"{n * stride * 8 / 1e6:.0f} MB in memory in the app); "
        f"{n_cut} cells ({n_cut / max(n, 1):.2%}) longer than that are resampled"
    )

    write_group(out, rings, stride)
    print(f'wrote {out}  (manifest segmentation path: "{out.name}")')
    return 0


if __name__ == "__main__":
    sys.exit(main())
