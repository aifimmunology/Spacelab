#!/usr/bin/env python3
"""Generate the synthetic test dataset under tests/fixtures/synthetic-data/.

The dataset is git-ignored, not committed (it is hundreds of zarr files): run
this (or `bun run fixture`) before the e2e suite or `DATA_DIR=...` dev runs.

The output is a minimal but complete *_app_ready directory the app can serve as
DATA_DIR, with one tissue per supported format:

- synthetic-tissue-01: the allen (`*-spatial-viz.zarr`) format, written here —
  OME-Zarr image pyramid, cell polygons with categorical + continuous
  annotations, per-gene transcript points, and the CSR density grid.
- synthetic-tissue-02: a scverse SpatialData store, written by
  generate_spatialdata_fixture.py with the real `spatialdata` library.

Both also carry a flat alternative segmentation (manifest "segmentations"),
in cell order, so annotations color it. It is used by the server tests, the
Playwright e2e suite, and the CI Docker smoke test.

The on-disk contract is derived from the app loaders (src/components/dataLoaders.ts,
CellsLayer.tsx, TranscriptsLayer.tsx, BlendedHeatmap.tsx, workers/) — see
tests/fixtures/FIXTURE_CONTRACT.md for the full spec. Key invariants:

- everything is zarr v2 (the viv image reader only supports v2)
- image arrays are 5-D TCZYX uint16, chunks (1,1,1,256,256)
- coordinates are in microns; the app multiplies by omeTiffScaleFactor
  (4.7058823 px/um, i.e. 0.2125 um/px) to land in image pixel space
- transcripts q_scores must be >= 30 (the default quality threshold)
- cells/.zattrs major_version must be 6, transcripts/.zattrs major_version 5

Deterministic: fixed RNG seed, no timestamps. Regenerate with:
    uv run --group dev python tests/fixtures/generate_fixture.py
(this also runs generate_spatialdata_fixture.py, which needs `uv` on PATH.)
"""

import json
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
import zarr
from numcodecs import Zlib
from PIL import Image

OUT = Path(__file__).resolve().parent / "synthetic-data"

# 0.2125 um/px (the app-side instrument constant); image is 512 px => ~108.8 um
UM_PER_PX = 0.2125
IMG_PX = 512
EXTENT_UM = IMG_PX * UM_PER_PX  # ~108.8

GENES = [f"GENE{chr(ord('A') + i)}" for i in range(20)]
CELL_TYPES = ["T cell", "B cell", "Macrophage"]

# The alternative segmentation every tissue carries (manifest "segmentations"):
# a zarr group in the layout scripts/geojson_to_flat_zarr.py writes.
ALT_SEGMENTATION = {"label": "Alternative segmentation", "path": "alt-cells"}

COMPRESSOR = Zlib(level=6)  # decodable by both zarr.js (image) and zarrita


def synth_image(rng: np.random.Generator, n_channels: int = 2) -> np.ndarray:
    """Smooth, structured 5-D TCZYX uint16 image (compresses well, renders non-blank)."""
    y, x = np.mgrid[0:IMG_PX, 0:IMG_PX].astype(np.float64)
    img = np.zeros((1, n_channels, 1, IMG_PX, IMG_PX), dtype=np.uint16)
    for c in range(n_channels):
        field = np.zeros_like(y)
        # a handful of gaussian "nuclei/stain" blobs per channel
        for _ in range(60):
            cx, cy = rng.uniform(40, IMG_PX - 40, size=2)
            sigma = rng.uniform(8, 25)
            amp = rng.uniform(0.4, 1.0)
            field += amp * np.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * sigma**2))
        # gentle illumination gradient so even empty regions are non-zero
        field += 0.15 * (x / IMG_PX) + 0.1 * (y / IMG_PX)
        field /= field.max()
        img[0, c, 0] = (field * 20000).astype(np.uint16)
    return img


def write_image_pyramid(root: Path, rng: np.random.Generator) -> None:
    """OME-Zarr v2 multiscales at <uuid>-spatial-viz.zarr/0/ (viv/zarr.js reader)."""
    img = synth_image(rng)
    levels = [img, img[:, :, :, ::2, ::2]]  # 512 and 256

    store = zarr.DirectoryStore(str(root / "0"))
    grp = zarr.group(store=store, overwrite=True)
    for i, level in enumerate(levels):
        grp.create_dataset(
            str(i),
            data=level,
            chunks=(1, 1, 1, 256, 256),
            dtype="<u2",
            compressor=COMPRESSOR,
        )

    grp.attrs.put(
        {
            "multiscales": [
                {
                    "version": "0.4",
                    "name": "synthetic tissue image",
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
                        for i in range(len(levels))
                    ],
                }
            ],
            "omero": {
                "version": "0.4",
                "name": "Synthetic Tissue",
                "channels": [
                    {
                        "label": "DAPI",
                        "color": "001AFF",
                        "active": True,
                        "coefficient": 1.0,
                        "family": "linear",
                        "inverted": False,
                        "window": {"min": 0, "max": 20000, "start": 500, "end": 18000},
                    },
                    {
                        "label": "CD45",
                        "color": "00FF00",
                        "active": True,
                        "coefficient": 1.0,
                        "family": "linear",
                        "inverted": False,
                        "window": {"min": 0, "max": 20000, "start": 500, "end": 15000},
                    },
                ],
            },
        }
    )


def cell_polygons(rng: np.random.Generator, n_cells: int, n_vertices: int = 25) -> tuple:
    """Flat float32 [x0,y0,...] polygon rings (microns) + centroids."""
    centroids = rng.uniform(8, EXTENT_UM - 8, size=(n_cells, 2))
    # n_vertices includes the closing vertex duplicating the first
    angles = np.linspace(0, 2 * np.pi, n_vertices - 1, endpoint=False)
    flat = np.empty((n_cells, n_vertices * 2), dtype=np.float32)
    for i in range(n_cells):
        radii = rng.uniform(1.5, 4.0, size=angles.shape)
        xs = centroids[i, 0] + radii * np.cos(angles)
        ys = centroids[i, 1] + radii * np.sin(angles)
        ring = np.stack([np.append(xs, xs[0]), np.append(ys, ys[0])], axis=1)
        flat[i] = ring.astype(np.float32).ravel()
    return flat.ravel(), centroids


def alt_segmentation_rings(
    rng: np.random.Generator, centroids: np.ndarray, min_verts: int = 6, max_verts: int = 12
) -> list[list[list[float]]]:
    """One closed ring per cell, in cell order, around the same centroids as the
    default outlines but with 6-12 vertices each, so vertex counts vary like a
    real alternative segmentation (Baysor, Proseg) and the two are visibly different."""
    rings = []
    for cx, cy in centroids:
        n = int(rng.integers(min_verts, max_verts + 1))
        angles = rng.uniform(0, 2 * np.pi) + np.linspace(0, 2 * np.pi, n, endpoint=False)
        radii = rng.uniform(2.0, 3.5, size=n)
        ring = [
            [round(float(cx + r * np.cos(a)), 3), round(float(cy + r * np.sin(a)), 3)]
            for r, a in zip(radii, angles)
        ]
        rings.append(ring + [ring[0]])
    return rings


def write_flat_segmentation(path: Path, rings: list) -> None:
    """Zarr v2 group of fixed-stride rings: polygon_vertices + a polygon_offset attr.

    Shorter rings are padded with their closing vertex, as geojson_to_flat_zarr.py
    does. Written by hand (one uncompressed chunk) so it is valid zarr v2 from both
    this generator's zarr<3 env and the SpatialData generator's zarr>=3 one.
    """
    stride = max(len(r) for r in rings)
    flat = np.array([r + [r[-1]] * (stride - len(r)) for r in rings], dtype="<f4").ravel()
    path.mkdir(parents=True)
    (path / ".zgroup").write_text(json.dumps({"zarr_format": 2}))
    (path / ".zattrs").write_text(json.dumps({"polygon_offset": stride * 2}))
    arr = path / "polygon_vertices"
    arr.mkdir()
    (arr / ".zarray").write_text(
        json.dumps(
            {
                "zarr_format": 2,
                "shape": [flat.size],
                "chunks": [flat.size],
                "dtype": "<f4",
                "compressor": None,
                "fill_value": 0.0,
                "filters": None,
                "order": "C",
            }
        )
    )
    (arr / "0").write_bytes(flat.tobytes())


def write_cells(root: Path, rng: np.random.Generator, n_cells: int) -> None:
    """anndata-style cells/ group (zarrita reader)."""
    store = zarr.DirectoryStore(str(root / "cells"))
    grp = zarr.group(store=store, overwrite=True)

    polygon_vertices, centroids = cell_polygons(rng, n_cells)
    polygon_offset = polygon_vertices.size // n_cells  # floats per polygon (50)

    uns = grp.create_group("uns")
    uns.create_dataset(
        "polygon_vertices", data=polygon_vertices, dtype="<f4", compressor=COMPRESSOR
    )

    obs = grp.create_group("obs")
    # categorical column: spatially banded so the legend looks sensible
    codes = np.minimum(
        (centroids[:, 0] / EXTENT_UM * len(CELL_TYPES)).astype(np.int8),
        len(CELL_TYPES) - 1,
    )
    cat = obs.create_group("cell_type")
    cat.attrs.put(
        {
            "categories": CELL_TYPES,
            "encoding-type": "categorical",
            "encoding-version": "0.2.0",
            "ordered": False,
        }
    )
    cat.create_dataset("codes", data=codes, dtype="|i1", compressor=COMPRESSOR)

    # continuous column
    score = (centroids[:, 1] / EXTENT_UM * 100).astype(np.float32)
    obs.create_dataset("score", data=score, dtype="<f4", compressor=COMPRESSOR)

    # dense expression matrix for counts/scores coloring
    x_mat = rng.poisson(lam=3.0, size=(n_cells, len(GENES))).astype(np.float32)
    grp.create_dataset("X", data=x_mat, dtype="<f4", chunks=(n_cells, 5), compressor=COMPRESSOR)

    # its own RNG, so adding it left every other array of the fixture unchanged
    write_flat_segmentation(
        root / "cells" / "uns" / ALT_SEGMENTATION["path"],
        alt_segmentation_rings(np.random.default_rng(n_cells), centroids),
    )

    grp.attrs.put(
        {
            "major_version": 6,
            "minor_version": 2,
            "name": "synthetic cells",
            "number_cells": int(n_cells),
            "spatial_units": "microns",
            "polygon_offset": int(polygon_offset),
            "annotation_dropdown_options": ["None", "cell_type", "score"],
            "celltype_hierarchy": {},
            "X_gene_names": GENES,
        }
    )


def write_transcripts(root: Path, rng: np.random.Generator, points_per_gene: int) -> int:
    """transcripts/ group: per-gene positions/q_scores + CSR density grid."""
    store = zarr.DirectoryStore(str(root / "transcripts"))
    grp = zarr.group(store=store, overwrite=True)

    positions = grp.create_group("positions")
    q_scores = grp.create_group("q_scores")
    gene_names_attr = {
        "gene_names": GENES,
        "info": "z.positions[i] contains flat array of x,y coordinates",
    }
    positions.attrs.put(gene_names_attr)
    q_scores.attrs.put(gene_names_attr)

    total_rnas = 0
    per_gene_points: list[np.ndarray] = []
    for i in range(len(GENES)):
        n = int(rng.integers(points_per_gene // 2, points_per_gene))
        # cluster each gene around a couple of hotspots for visible structure
        hotspots = rng.uniform(15, EXTENT_UM - 15, size=(2, 2))
        which = rng.integers(0, len(hotspots), size=n)
        pts = hotspots[which] + rng.normal(0, 6.0, size=(n, 2))
        pts = np.clip(pts, 0, EXTENT_UM - 0.01).astype(np.float32)
        # q in [30, 40] — above the app's default quality threshold of 30
        q = rng.uniform(30, 40, size=n).astype(np.float32)

        positions.create_dataset(str(i), data=pts, dtype="<f4", compressor=COMPRESSOR)
        q_scores.create_dataset(str(i), data=q, dtype="<f4", compressor=COMPRESSOR)
        per_gene_points.append(pts)
        total_rnas += n

    # CSR density grid: 10-um bins, genes stacked vertically in indptr
    bin_um = 10.0
    rows = cols = int(np.ceil(EXTENT_UM / bin_um))
    density = grp.create_group("density").create_group("gene")
    density.attrs.put(
        {
            "origin": {"x": 0.0, "y": 0.0},
            "gene_names": GENES,
            "rows": rows,
            "cols": cols,
        }
    )

    indptr = [0]
    indices: list[int] = []
    data: list[int] = []
    for pts in per_gene_points:
        col_bin = np.minimum((pts[:, 0] / bin_um).astype(int), cols - 1)
        row_bin = np.minimum((pts[:, 1] / bin_um).astype(int), rows - 1)
        for r in range(rows):
            in_row = col_bin[row_bin == r]
            if in_row.size:
                uniq, counts = np.unique(in_row, return_counts=True)
                indices.extend(uniq.tolist())
                data.extend(counts.tolist())
            indptr.append(len(indices))

    density.create_dataset(
        "indptr", data=np.asarray(indptr, dtype="<i4"), dtype="<i4", compressor=COMPRESSOR
    )
    density.create_dataset(
        "indices", data=np.asarray(indices, dtype="<i4"), dtype="<i4", compressor=COMPRESSOR
    )
    density.create_dataset(
        "data", data=np.asarray(data, dtype="<i4"), dtype="<i4", compressor=COMPRESSOR
    )

    grp.attrs.put(
        {
            "major_version": 5,
            "minor_version": 0,
            "name": "synthetic transcripts",
            "number_genes": len(GENES),
            "number_rnas": int(total_rnas),
            "spatial_units": "microns",
        }
    )
    return total_rnas


def write_thumbnail(root: Path, rng: np.random.Generator) -> None:
    field = synth_image(rng, n_channels=1)[0, 0, 0]
    small = field[::4, ::4]  # 128x128
    arr = (small / small.max() * 255).astype(np.uint8)
    rgb = np.stack([arr // 4, arr // 3, arr], axis=-1)  # blue-ish DAPI look
    Image.fromarray(rgb, mode="RGB").save(root / "thumbnail.png")


def write_gene_panel(root: Path, species: str, tissue: str) -> None:
    (root / "gene_panel.json").write_text(
        json.dumps(
            {
                "payload": {
                    "panel": {
                        "species": species,
                        "tissue": tissue,
                        "num_gene_targets": len(GENES),
                    },
                    "chemistry": {"version": "1.0"},
                }
            },
            indent=2,
        )
    )


def write_tissue(uuid: str, seed: int, n_cells: int, species: str, tissue: str) -> dict:
    rng = np.random.default_rng(seed)
    root = OUT / f"{uuid}-spatial-viz.zarr"
    root.mkdir(parents=True)

    write_image_pyramid(root, rng)
    write_cells(root, rng, n_cells)
    total_rnas = write_transcripts(root, rng, points_per_gene=300)
    write_thumbnail(root, rng)
    write_gene_panel(root, species, tissue)

    return {
        "majorLabel": f"Synthetic {tissue}",
        "description": f"Deterministic synthetic {tissue.lower()} dataset for tests "
        f"({n_cells} cells, {total_rnas} transcripts).",
        "nCells": str(n_cells),
        "filterableMetadata": {
            "species": species,
            "tissueType": tissue,
            "platform": "Xenium 1.0",
        },
        "sampleInfo": [
            {"label": "Source", "value": "tests/fixtures/generate_fixture.py"},
            {"label": "Seed", "value": str(seed)},
        ],
        "obsColumnsToKeep": ["cell_type", "score"],
        "segmentations": [ALT_SEGMENTATION],
    }


def write_spatialdata_tissue(uuid: str, seed: int, n_cells: int) -> None:
    """Runs the SpatialData generator in its own uv environment: `spatialdata`
    needs zarr>=3, and this generator (like the prep pipeline) pins zarr<3."""
    script = Path(__file__).resolve().parent / "generate_spatialdata_fixture.py"
    subprocess.run(
        [
            "uv",
            "run",
            "--quiet",
            str(script),
            str(OUT / f"{uuid}-spatial-viz.zarr"),
            "--seed",
            str(seed),
            "--cells",
            str(n_cells),
        ],
        check=True,
        stdout=sys.stdout,
        stderr=sys.stderr,
    )


def main() -> None:
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir(parents=True)

    manifest = {
        "synthetic-tissue-01": write_tissue(
            "synthetic-tissue-01", seed=101, n_cells=300, species="Human", tissue="Tonsil"
        ),
    }
    write_spatialdata_tissue("synthetic-tissue-02", seed=202, n_cells=250)
    manifest["synthetic-tissue-02"] = {
        "dataSourceType": "spatialData",
        "majorLabel": "Synthetic Spleen",
        "description": "Deterministic synthetic spleen dataset for tests, as a scverse "
        "SpatialData store (250 cells).",
        "nCells": "250",
        "filterableMetadata": {
            "species": "Mouse",
            "tissueType": "Spleen",
            "platform": "Xenium 1.0",
        },
        "sampleInfo": [
            {"label": "Source", "value": "tests/fixtures/generate_spatialdata_fixture.py"},
            {"label": "Seed", "value": "202"},
        ],
        "obsColumnsToKeep": ["cell_type", "score"],
        "segmentations": [ALT_SEGMENTATION],
    }
    # exercise the customColors manifest path on one tissue
    manifest["synthetic-tissue-02"]["customColors"] = {
        "cell_type": {
            "continuous": False,
            "colors": {"T cell": [130, 70, 255], "B cell": [0, 165, 155]},
        },
        "score": {"continuous": True, "colors": [[13, 8, 135], [240, 249, 33]]},
    }

    (OUT / "tissue-set-manifest.json").write_text(json.dumps(manifest, indent=2))

    total = sum(f.stat().st_size for f in OUT.rglob("*") if f.is_file())
    print(f"Wrote {OUT} ({total / 1e6:.2f} MB across {sum(1 for _ in OUT.rglob('*'))} entries)")


if __name__ == "__main__":
    main()
