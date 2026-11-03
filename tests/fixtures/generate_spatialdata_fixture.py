# /// script
# requires-python = "==3.11.*"
# dependencies = ["spatialdata==0.7.3", "pillow", "numcodecs", "pyarrow"]
# ///
"""Write the synthetic SpatialData tissue of the generated test fixture.

A real scverse store, written by the `spatialdata` library itself (zarr v3 with
consolidated metadata, as spatialdata_io's Xenium reader writes), laid out like
a Xenium run converted to SpatialData:

  images/morphology          2-channel OME-NGFF pyramid, in image pixels
  shapes/cell_boundaries     GeoParquet cell outlines, in um, index `cell_id`
  points/transcripts         x, y (um), feature_name, qv
  tables/table               AnnData: obs cell_id / cell_type / score / region,
                             var = genes, dense X; annotates cell_boundaries
                             by `cell_id`

Shapes and points carry a um -> px scale to the shared `global` coordinate
system, so the app's transform handling is exercised. Extras outside
SpatialData's own elements, at paths the app reads:

  images/thumbnail.png               landing-page card
  shapes/cell_boundaries/alt-cells/  flat alternative segmentation (zarr v2
                                     group), in cell order, in the shapes' um
  points/transcripts/points.zarr     the Hilbert LOD transcript store `spacelab
                                     prep` writes (spacelab.hlod), so the app
                                     streams transcripts by viewport; the parquet
                                     stays, read with `?hlod=off`

There is no shapes.zarr sidecar, so cells are read from the GeoParquet.

Called by generate_fixture.py; standalone it is

    uv run tests/fixtures/generate_spatialdata_fixture.py OUT.zarr [--seed N] [--cells N]

Python 3.11 is pinned because spatialdata's numba dependency has no working
llvmlite build for 3.12 at the time of writing.
"""

import argparse
import importlib.util
import shutil
import sys
import warnings
from pathlib import Path

import anndata as ad
import geopandas as gpd
import numpy as np
import pandas as pd
import pyarrow.parquet as pq
import spatialdata as sd
from shapely.geometry import Polygon
from spatialdata.models import Image2DModel, PointsModel, ShapesModel, TableModel
from spatialdata.transformations import Identity, Scale

# Shared image/polygon/segmentation helpers, so both fixture tissues look alike.
_spec = importlib.util.spec_from_file_location(
    "generate_fixture", Path(__file__).resolve().parent / "generate_fixture.py"
)
fx = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(fx)

IMAGE, SHAPES, POINTS, TABLE = "morphology", "cell_boundaries", "transcripts", "table"

# The builder `spacelab prep` uses, from the source tree.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "py" / "src"))
from spacelab.hlod.build import build as build_hlod  # noqa: E402

# prep's settings except the sizes: with prep's P every fixture gene (150-300
# transcripts) would sit in level 0, so a small P gives each gene 2-3 levels for
# the e2e journeys to stream, and small chunks/shards make reads cross shards.
HLOD_OPTIONS = {"P": 64, "chunk": 512, "shard": 2048}


def build(rng: np.random.Generator, n_cells: int) -> tuple[sd.SpatialData, list]:
    um_to_px = Scale([1 / fx.UM_PER_PX, 1 / fx.UM_PER_PX], axes=("x", "y"))

    img = fx.synth_image(rng)[0, :, 0]  # (c, y, x)
    image = Image2DModel.parse(
        img,
        dims=("c", "y", "x"),
        c_coords=["DAPI", "CD45"],
        scale_factors=[2],
        chunks=(1, 256, 256),
        transformations={"global": Identity()},
    )

    flat, centroids = fx.cell_polygons(rng, n_cells)
    rings = flat.reshape(n_cells, -1, 2)
    cell_ids = [f"cell-{i:04d}" for i in range(n_cells)]
    shapes = ShapesModel.parse(
        gpd.GeoDataFrame(
            {"geometry": [Polygon(r) for r in rings]},
            index=pd.Index(cell_ids, name="cell_id"),
        ),
        transformations={"global": um_to_px},
    )

    codes = np.minimum(
        (centroids[:, 0] / fx.EXTENT_UM * len(fx.CELL_TYPES)).astype(int),
        len(fx.CELL_TYPES) - 1,
    )
    obs = pd.DataFrame(
        {
            "cell_id": cell_ids,
            "cell_type": pd.Categorical.from_codes(codes, fx.CELL_TYPES),
            "score": (centroids[:, 1] / fx.EXTENT_UM * 100).astype(np.float32),
            "region": pd.Categorical([SHAPES] * n_cells),
        },
        index=[str(i) for i in range(n_cells)],
    )
    x_mat = rng.poisson(lam=3.0, size=(n_cells, len(fx.GENES))).astype(np.float32)
    table = TableModel.parse(
        ad.AnnData(X=x_mat, obs=obs, var=pd.DataFrame(index=fx.GENES)),
        region=SHAPES,
        region_key="region",
        instance_key="cell_id",
    )

    # per-gene hotspots, q >= 30 (the app's default quality threshold)
    xs, ys, genes = [], [], []
    for gene in fx.GENES:
        n = int(rng.integers(150, 300))
        hotspots = rng.uniform(15, fx.EXTENT_UM - 15, size=(2, 2))
        pts = hotspots[rng.integers(0, 2, size=n)] + rng.normal(0, 6.0, size=(n, 2))
        pts = np.clip(pts, 0, fx.EXTENT_UM - 0.01)
        xs.append(pts[:, 0])
        ys.append(pts[:, 1])
        genes += [gene] * n
    n_points = len(genes)
    points = PointsModel.parse(
        pd.DataFrame(
            {
                "x": np.concatenate(xs).astype(np.float32),
                "y": np.concatenate(ys).astype(np.float32),
                "feature_name": pd.Categorical(genes, categories=fx.GENES),
                "qv": rng.uniform(30, 40, size=n_points).astype(np.float32),
            }
        ),
        coordinates={"x": "x", "y": "y"},
        feature_key="feature_name",
        transformations={"global": um_to_px},
    )

    sdata = sd.SpatialData(
        images={IMAGE: image},
        shapes={SHAPES: shapes},
        points={POINTS: points},
        tables={TABLE: table},
    )
    return sdata, fx.alt_segmentation_rings(rng, centroids)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("out", type=Path, help="the <uuid>-spatial-viz.zarr store to (re)write")
    ap.add_argument("--seed", type=int, default=202)
    ap.add_argument("--cells", type=int, default=250)
    args = ap.parse_args()

    rng = np.random.default_rng(args.seed)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")  # spatialdata/xarray deprecation chatter
        sdata, alt_rings = build(rng, args.cells)
        if args.out.exists():
            shutil.rmtree(args.out)
        sdata.write(args.out)

    fx.write_thumbnail(args.out / "images", rng)
    fx.write_flat_segmentation(
        args.out / "shapes" / SHAPES / fx.ALT_SEGMENTATION["path"], alt_rings
    )
    points_dir = args.out / "points" / POINTS
    # Passed as a table, with the source recorded relative to the element: a path
    # would put this machine's absolute path into the committed fixture.
    table = pq.read_table(points_dir / "points.parquet")
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")  # zarr's consolidated-metadata notice
        build_hlod(
            table,
            str(points_dir / "points.zarr"),
            gene_col="feature_name",
            x_col="x",
            y_col="y",
            columns=["qv"],
            extra_attrs={
                "source_element": f"points/{POINTS}",
                "source": {"path": "points.parquet", "rows": table.num_rows},
            },
            log=lambda _: None,
            **HLOD_OPTIONS,
        )
    print(f"Wrote SpatialData store {args.out}")


if __name__ == "__main__":
    main()
