#!/usr/bin/env python3
"""Generate a mock *_app_ready dataset with ~1M cells for GeoJSON segmentation demos.

One tissue, Xenium-scale (10 x 10 mm, cells ~8 um on a jittered 10 um grid):

- cells/uns/polygon_vertices     the default (flat, fixed-stride) outlines
- cells/uns/<geojson name>       the SAME outlines as a GeoJSON GeometryCollection,
                                 listed under the manifest's "segmentations"
- cells/obs                      cell_type (8 spatially patterned types) + score,
                                 one row per polygon, so per-cell coloring applies
                                 to both segmentations
- a full-size image pyramid whose chunks are never written: every tile reads as
  the fill value (a flat background), so it costs nothing on disk

Polygons have 6-16 distinct vertices each, so vertex counts vary like real
segmentations (Baysor, Proseg) rather than the fixed 25 of Xenium outlines.

Everything else (transcripts, thumbnail, gene panel) comes from the test fixture
generator, so the on-disk contract matches tests/fixtures/FIXTURE_CONTRACT.md.

    uv run --group dev python scripts/generate_mock_geojson_demo.py OUT_DIR [--cells N]
"""

import argparse
import importlib.util
import json
import math
import shutil
import time
from pathlib import Path

import numpy as np
import zarr

FIXTURE = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "generate_fixture.py"
_spec = importlib.util.spec_from_file_location("generate_fixture", FIXTURE)
fx = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(fx)

UUID = "mock-1m-geojson"
GEOJSON_NAME = "mock-polygons.geojson"
CELL_TYPES = [
    "T cell",
    "B cell",
    "Macrophage",
    "Fibroblast",
    "Endothelial",
    "Epithelial",
    "Plasma cell",
    "Dendritic cell",
]
SPACING_UM = 10.0
MIN_VERTS, MAX_VERTS = 6, 16  # distinct vertices; rings repeat the first to close
BACKGROUND = 2500  # image fill value, inside the omero window so it renders dim


def polygons(rng: np.random.Generator, n_cells: int):
    """Irregular rings on a jittered grid: (x, y) of shape (n, MAX_VERTS + 1) in um,
    per-cell distinct-vertex counts, centroids, and the grid side length."""
    side = math.ceil(math.sqrt(n_cells))
    gy, gx = np.divmod(np.arange(n_cells), side)
    cx = (gx + 0.5) * SPACING_UM + rng.uniform(-2.5, 2.5, n_cells)
    cy = (gy + 0.5) * SPACING_UM + rng.uniform(-2.5, 2.5, n_cells)

    n_verts = rng.integers(MIN_VERTS, MAX_VERTS + 1, n_cells)
    k = np.arange(MAX_VERTS + 1)
    # vertex k of cell i sits at angle 2*pi*k/n_i; k >= n_i repeats vertex 0, which
    # both closes the ring and pads it to the fixed stride
    k_eff = np.where(k[None, :] < n_verts[:, None], k[None, :], 0)
    phase = rng.uniform(0, 2 * np.pi, n_cells)[:, None]
    angle = phase + 2 * np.pi * k_eff / n_verts[:, None]
    radius = rng.uniform(3.0, 4.2, n_cells)[:, None] * rng.uniform(
        0.8, 1.0, (n_cells, MAX_VERTS + 1)
    )
    radius = np.take_along_axis(radius, k_eff, axis=1)  # closing vertex == vertex 0
    xs = cx[:, None] + radius * np.cos(angle)
    ys = cy[:, None] + radius * np.sin(angle)
    return xs, ys, n_verts, np.stack([cx, cy], axis=1), side


def write_geojson(path: Path, xs: np.ndarray, ys: np.ndarray, n_verts: np.ndarray) -> None:
    """GeometryCollection of closed Polygon rings, 2-decimal um coordinates."""
    xs = np.round(xs, 2)
    ys = np.round(ys, 2)
    with path.open("w") as f:
        f.write('{"type":"GeometryCollection","geometries":[')
        for i in range(len(n_verts)):
            n = int(n_verts[i]) + 1  # include the closing vertex
            ring = ",".join(f"[{x:.2f},{y:.2f}]" for x, y in zip(xs[i, :n], ys[i, :n]))
            f.write(
                ("," if i else "") + '{"type":"Polygon","cell":%d,"coordinates":[[%s]]}' % (i, ring)
            )
        f.write("]}")


def write_image(root: Path, extent_um: float) -> None:
    """Full-size OME-Zarr v2 pyramid with no chunks: every tile is the fill value."""
    size = math.ceil(extent_um / fx.UM_PER_PX / 256) * 256
    n_levels = max(1, math.ceil(math.log2(size / 512)) + 1)
    grp = zarr.group(store=zarr.DirectoryStore(str(root / "0")), overwrite=True)
    for i in range(n_levels):
        s = math.ceil(size / 2**i)
        grp.create_dataset(
            str(i),
            shape=(1, 2, 1, s, s),
            chunks=(1, 1, 1, 256, 256),
            dtype="<u2",
            compressor=fx.COMPRESSOR,
            fill_value=BACKGROUND,
            write_empty_chunks=False,
        )
    channel = lambda label, color: {  # noqa: E731
        "label": label,
        "color": color,
        "active": True,
        "coefficient": 1.0,
        "family": "linear",
        "inverted": False,
        "window": {"min": 0, "max": 20000, "start": 0, "end": 20000},
    }
    grp.attrs.put(
        {
            "multiscales": [
                {
                    "version": "0.4",
                    "name": "mock tissue image",
                    "axes": [
                        {"name": "t", "type": "time"},
                        {"name": "c", "type": "channel"},
                        {"name": "z", "type": "space"},
                        {"name": "y", "type": "space"},
                        {"name": "x", "type": "space"},
                    ],
                    "datasets": [
                        {
                            "path": str(i),
                            "coordinateTransformations": [
                                {"type": "scale", "scale": [1, 1, 1, 2**i, 2**i]}
                            ],
                        }
                        for i in range(n_levels)
                    ],
                }
            ],
            "omero": {
                "version": "0.4",
                "name": "Mock Tissue",
                "channels": [channel("DAPI", "001AFF"), channel("CD45", "00FF00")],
            },
        }
    )
    print(f"  image: {size} px square, {n_levels} levels, no chunks written")


def write_cells(root: Path, rng, xs, ys, n_verts, centroids, extent_um: float) -> None:
    n_cells = len(n_verts)
    grp = zarr.group(store=zarr.DirectoryStore(str(root / "cells")), overwrite=True)

    flat = np.stack([xs, ys], axis=2).astype(np.float32).reshape(n_cells, -1)
    polygon_offset = flat.shape[1]  # floats per cell: (MAX_VERTS + 1) * 2
    uns = grp.create_group("uns")
    uns.create_dataset(
        "polygon_vertices",
        data=flat.ravel(),
        dtype="<f4",
        chunks=(polygon_offset * 65536,),
        compressor=fx.COMPRESSOR,
    )

    # cell types in patches: a coarse noise field over the tissue, banded
    u = centroids[:, 0] / extent_um
    v = centroids[:, 1] / extent_um
    field = (
        np.sin(7.1 * u + 1.3) * np.cos(5.3 * v - 0.4)
        + 0.6 * np.sin(17.0 * (u + v))
        + 0.25 * rng.standard_normal(n_cells)
    )
    ranks = np.argsort(np.argsort(field))
    codes = (ranks * len(CELL_TYPES) // n_cells).astype(np.int8)
    obs = grp.create_group("obs")
    cat = obs.create_group("cell_type")
    cat.attrs.put(
        {
            "categories": CELL_TYPES,
            "encoding-type": "categorical",
            "encoding-version": "0.2.0",
            "ordered": False,
        }
    )
    cat.create_dataset("codes", data=codes, dtype="|i1", compressor=fx.COMPRESSOR)
    score = (100 * (0.5 + 0.5 * np.sin(3.0 * u) * np.cos(2.0 * v))).astype(np.float32)
    obs.create_dataset("score", data=score, dtype="<f4", compressor=fx.COMPRESSOR)

    x_mat = rng.poisson(lam=2.0, size=(n_cells, len(fx.GENES))).astype(np.float32)
    grp.create_dataset("X", data=x_mat, dtype="<f4", chunks=(65536, 5), compressor=fx.COMPRESSOR)

    grp.attrs.put(
        {
            "major_version": 6,
            "minor_version": 2,
            "name": "mock cells",
            "number_cells": int(n_cells),
            "spatial_units": "microns",
            "polygon_offset": int(polygon_offset),
            "annotation_dropdown_options": ["None", "cell_type", "score"],
            "celltype_hierarchy": {},
            "X_gene_names": fx.GENES,
        }
    )


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("out", type=Path, help="directory to create (the app's DATA_DIR)")
    ap.add_argument("--cells", type=int, default=1_000_000)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--force", action="store_true", help="replace OUT if it exists")
    args = ap.parse_args()

    if args.out.exists():
        if not args.force:
            raise SystemExit(f"{args.out} exists; pass --force to replace it")
        shutil.rmtree(args.out)
    root = args.out / f"{UUID}-spatial-viz.zarr"
    root.mkdir(parents=True)
    rng = np.random.default_rng(args.seed)
    t0 = time.time()

    xs, ys, n_verts, centroids, side = polygons(rng, args.cells)
    extent_um = side * SPACING_UM
    print(
        f"  {args.cells:,} polygons, {n_verts.sum():,} distinct vertices, {extent_um / 1000:.1f} mm"
    )

    # the transcripts writer sizes its hotspots and density grid off EXTENT_UM
    fx.EXTENT_UM = extent_um
    write_image(root, extent_um)
    write_cells(root, rng, xs, ys, n_verts, centroids, extent_um)
    geojson = root / "cells" / "uns" / GEOJSON_NAME
    write_geojson(geojson, xs, ys, n_verts)
    print(f"  {GEOJSON_NAME}: {geojson.stat().st_size / 1e6:.0f} MB")
    total_rnas = fx.write_transcripts(root, rng, points_per_gene=20_000)
    fx.write_thumbnail(root, rng)
    fx.write_gene_panel(root, "Human", "Lung")

    manifest = {
        UUID: {
            "majorLabel": f"Mock {args.cells / 1e6:g}M cells (GeoJSON demo)",
            "description": f"Synthetic {extent_um / 1000:.0f} mm tissue: {args.cells:,} "
            f"irregular cells ({MIN_VERTS}-{MAX_VERTS} vertices), {total_rnas:,} transcripts. "
            "Default and GeoJSON segmentations are the same polygons.",
            "nCells": f"{args.cells / 1e6:g}M",
            "filterableMetadata": {"species": "Human", "tissueType": "Lung", "platform": "Mock"},
            "sampleInfo": [
                {"label": "Source", "value": "scripts/generate_mock_geojson_demo.py"},
                {"label": "Seed", "value": str(args.seed)},
            ],
            "obsColumnsToKeep": ["cell_type", "score"],
            "segmentations": [{"label": "GeoJSON (same polygons)", "path": GEOJSON_NAME}],
        }
    }
    (args.out / "tissue-set-manifest.json").write_text(json.dumps(manifest, indent=2))
    total = sum(f.stat().st_size for f in args.out.rglob("*") if f.is_file())
    print(f"Wrote {args.out} ({total / 1e6:.0f} MB) in {time.time() - t0:.0f} s")


if __name__ == "__main__":
    main()
