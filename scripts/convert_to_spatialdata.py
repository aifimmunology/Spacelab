"""Convert Spacelab "allen" stores (<uuid>-spatial-viz.zarr) to SpatialData stores.

Reads the allen layout written by Spacelab/data/prep_xenium_data.py, in place
(the inputs are a read-only GCS fuse mount):

  0/<level>                OME-NGFF 0.4 pyramid, (t, c, z, y, x), image pixels
  cells/                   AnnData: obs, dense X, uns/polygon_vertices (um)
  transcripts/positions/i  per-gene (n, 2) x/y in um; q_scores/i alongside

and writes <out>/<uuid>.zarr with the spatialdata library itself, laid out as
the Spacelab fixture (tests/fixtures/generate_spatialdata_fixture.py) and
spatialdata-io's Xenium reader do:

  images/morphology_focus  (c, y, x) pyramid, the input's levels as they are
  shapes/cell_boundaries   GeoParquet outlines, um, index cell_id
  points/transcripts       x, y (um), feature_name, qv
  tables/table             AnnData, CSC X, annotates cell_boundaries by cell_id

Shapes and points carry a um -> px Scale to the image's `global` system. Each
store is then run through Spacelab's prep_spatialdata.py (thumbnail, the
shapes.zarr and Hilbert-LOD points.zarr sidecars the app streams from).

The tissue-set-manifest.json is copied from --manifest with every entry's
dataSourceType set to "spatialData".

    .venv/bin/python convert_to_spatialdata.py --manifest M.json --out spatialdata/ SRC.zarr...
"""

import argparse
import copy
import importlib.util
import json
import logging
import os
import shutil
import sys
import time
import traceback
import warnings
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import anndata as ad
import dask
import dask.array as da
import geopandas as gpd
import numpy as np
import pandas as pd
import scipy.sparse as sp
import shapely
import spatialdata as sd
import zarr
from spatialdata.models import Image2DModel, PointsModel, ShapesModel, TableModel
from spatialdata.transformations import Identity, Scale, set_transformation
from spatialdata.transformations._utils import compute_coordinates
from xarray import DataArray, Dataset, DataTree

IMAGE, SHAPES, POINTS, TABLE = "morphology_focus", "cell_boundaries", "transcripts", "table"
DEFAULT_UM_PER_PX = 0.2125  # Xenium morphology pixel size
MANIFEST = "tissue-set-manifest.json"
PREP_SCRIPT = Path(__file__).resolve().parent / "Spacelab" / "data" / "prep_spatialdata.py"

log = logging.getLogger("convert")


def uuid_of(src: Path) -> str:
    return src.name.removesuffix(".zarr").removesuffix("-spatial-viz")


def dedupe_labels(labels: list[str]) -> list[str]:
    """SpatialData needs unique channel names; a repeat gets ' (2)', ' (3)', ..."""
    seen: dict[str, int] = {}
    out = []
    for label in labels:
        seen[label] = seen.get(label, 0) + 1
        out.append(label if seen[label] == 1 else f"{label} ({seen[label]})")
    return out


# --- image ---

def um_per_px(ms: dict) -> float:
    """Level-0 pixel size. Stores written from a merged OME-TIFF record it as the
    level-0 scale (0.2125 um); Xenium-only ones have scale 1, i.e. no size."""
    axes = [a["name"] for a in ms["axes"]]
    scale = next((t["scale"] for t in ms["datasets"][0].get("coordinateTransformations", [])
                  if t["type"] == "scale"), None)
    unit = ms["axes"][axes.index("x")].get("unit")
    if scale and unit == "micrometer" and scale[axes.index("x")] != 1.0:
        return float(scale[axes.index("x")])
    return DEFAULT_UM_PER_PX


def build_image(src: Path) -> tuple[DataTree, list[dict], float]:
    attrs = json.loads((src / "0" / ".zattrs").read_text())
    ms = attrs["multiscales"][0]
    axes = [a["name"] for a in ms["axes"]]
    if axes != ["t", "c", "z", "y", "x"]:
        raise ValueError(f"unexpected image axes {axes}")
    omero = attrs.get("omero", {}).get("channels", [])
    labels = dedupe_labels([ch.get("label") or f"Channel {i}" for i, ch in enumerate(omero)])

    levels = {}
    for i, d in enumerate(ms["datasets"]):
        arr = da.from_zarr(str(src / "0" / d["path"]))
        if arr.shape[0] != 1 or arr.shape[2] != 1:
            raise ValueError(f"level {d['path']}: t/z must be singleton, shape {arr.shape}")
        # Native byte order: the allen pyramid is big-endian (Bio-Formats).
        cyx = arr[0, :, 0].astype(np.uint16)
        if len(labels) != cyx.shape[0]:
            raise ValueError(f"{len(labels)} omero channels for {cyx.shape[0]} image channels")
        levels[f"scale{i}"] = Dataset({"image": DataArray(cyx, dims=("c", "y", "x"),
                                                          coords={"c": labels})})
    tree = DataTree.from_dict(levels)
    set_transformation(tree, {"global": Identity()}, set_all=True)
    tree = compute_coordinates(tree)
    Image2DModel.validate(tree)

    # spatialdata writes channel labels only; keep the prep's color/window/active
    # (the app reads window and active from omero when the manifest has none).
    channels = []
    for label, ch in zip(labels, omero):
        ch = copy.deepcopy(ch)
        ch["label"] = label
        channels.append(ch)
    return tree, channels, um_per_px(ms)


def patch_omero(store: Path, channels: list[dict]) -> None:
    meta_path = store / "images" / IMAGE / "zarr.json"
    meta = json.loads(meta_path.read_text())
    written = [c["label"] for c in meta["attributes"]["ome"]["omero"]["channels"]]
    if written != [c["label"] for c in channels]:
        raise ValueError(f"image channels {written} != {[c['label'] for c in channels]}")
    meta["attributes"]["ome"]["omero"]["channels"] = channels
    meta_path.write_text(json.dumps(meta, indent=2))


# --- cells ---

def build_shapes(cells: zarr.Group, cell_ids: np.ndarray, to_px: Scale) -> gpd.GeoDataFrame:
    stride = int(cells["uns/polygon_offset"][()])
    flat = cells["uns/polygon_vertices"][...]
    n = len(cell_ids)
    if flat.size != n * stride:
        raise ValueError(f"polygon_vertices holds {flat.size / stride:g} cells, obs {n}")
    rings = flat.reshape(n, stride // 2, 2).astype(np.float64)
    bad = ~np.isfinite(rings).all(axis=(1, 2))
    if bad.any():
        raise ValueError(f"{int(bad.sum())} cells have non-finite outline vertices")
    geoms = shapely.polygons(rings)
    gdf = gpd.GeoDataFrame({"geometry": geoms}, index=pd.Index(cell_ids, name="cell_id"))
    return ShapesModel.parse(gdf, transformations={"global": to_px})


def build_table(src: Path, cell_attrs: dict) -> ad.AnnData:
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        adata = ad.read_zarr(src / "cells")
    adata.uns = {}  # polygon_vertices/offset: they become shapes/cell_boundaries
    # The allen prep's "All cells" placeholder; the app adds its own "None" option.
    adata.obs = adata.obs.drop(columns=["None"], errors="ignore")
    cell_ids = adata.obs_names.to_numpy().astype(str)
    adata.obs.index = pd.Index(cell_ids)  # unnamed, so the cell_id column may share the name
    adata.obs.insert(0, "cell_id", cell_ids)
    adata.obs["region"] = pd.Categorical([SHAPES] * adata.n_obs)
    # The app reads a gene's per-cell column; CSC stores columns contiguously.
    x = adata.X[...] if not isinstance(adata.X, np.ndarray) else adata.X
    adata.X = sp.csc_matrix(np.asarray(x, dtype=np.float32))
    for key in ("celltype_hierarchy", "segmentation_methods"):
        if key in cell_attrs:
            adata.uns[key] = cell_attrs[key]
    return TableModel.parse(adata, region=SHAPES, region_key="region", instance_key="cell_id")


# --- transcripts ---

def build_points(src: Path, to_px: Scale) -> tuple[object, int, int | None]:
    tx = zarr.open_group(str(src / "transcripts"), mode="r")
    genes = list(tx["positions"].attrs["gene_names"])
    xs, ys, qs, codes = [], [], [], []
    for i in range(len(genes)):
        pos = tx[f"positions/{i}"][...]
        q = tx[f"q_scores/{i}"][...]
        if pos.shape != (len(q), 2):
            raise ValueError(f"gene {genes[i]}: positions {pos.shape}, q_scores {q.shape}")
        xs.append(pos[:, 0])
        ys.append(pos[:, 1])
        qs.append(q)
        codes.append(np.full(len(q), i, dtype=np.int16))
    df = pd.DataFrame({
        "x": np.concatenate(xs).astype(np.float32),
        "y": np.concatenate(ys).astype(np.float32),
        "feature_name": pd.Categorical.from_codes(np.concatenate(codes), categories=genes),
        "qv": np.concatenate(qs).astype(np.float32),
    })
    expected = tx.attrs.get("number_rnas")
    n = len(df)
    points = PointsModel.parse(df, coordinates={"x": "x", "y": "y"}, feature_key="feature_name",
                               transformations={"global": to_px})
    return points, n, expected


# --- one tissue ---

def load_prep():
    spec = importlib.util.spec_from_file_location("prep_spatialdata", PREP_SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def convert_one(src: str, out_dir: str, threads: int, skip_prep: bool) -> dict:
    src, out_dir = Path(src), Path(out_dir)
    uuid = uuid_of(src)
    store = out_dir / f"{uuid}.zarr"
    t0 = time.time()
    dask.config.set(scheduler="threads", num_workers=threads)
    warnings.simplefilter("ignore")
    report = {"uuid": uuid, "src": str(src)}

    cells = zarr.open_group(str(src / "cells"), mode="r")
    cell_attrs = dict(cells.attrs)
    image, channels, px = build_image(src)
    to_px = Scale([1 / px, 1 / px], axes=("x", "y"))
    table = build_table(src, cell_attrs)
    shapes = build_shapes(cells, table.obs["cell_id"].to_numpy(), to_px)
    points, n_points, expected_points = build_points(src, to_px)
    report.update(um_per_px=px, channels=[c["label"] for c in channels], n_cells=table.n_obs,
                  n_genes=table.n_vars, n_transcripts=n_points,
                  transcripts_in_attrs=expected_points)

    # Sanity: outlines must sit on the image (both in um after the scale).
    h, w = image["scale0"]["image"].shape[-2:]
    minx, miny, maxx, maxy = shapes.total_bounds
    report["outline_bounds_px"] = [minx / px, miny / px, maxx / px, maxy / px]
    report["image_px"] = [w, h]
    if minx < -1 or miny < -1 or maxx / px > w * 1.01 or maxy / px > h * 1.01:
        raise ValueError(f"outlines {report['outline_bounds_px']} fall outside the {w}x{h} image")

    sdata = sd.SpatialData(images={IMAGE: image}, shapes={SHAPES: shapes},
                           points={POINTS: points}, tables={TABLE: table})
    tmp = out_dir / f".{uuid}.zarr.partial"
    if tmp.exists():
        shutil.rmtree(tmp)
    sdata.write(tmp)
    patch_omero(tmp, channels)
    zarr.consolidate_metadata(str(tmp))
    if store.exists():
        shutil.rmtree(store)
    os.rename(tmp, store)
    report["write_s"] = round(time.time() - t0)

    if not skip_prep:
        prep = load_prep()
        prepped = prep.prep_spatialdata(str(store), image=IMAGE, shapes=SHAPES, points=POINTS,
                                        table=TABLE, overwrite=lambda _key: False)
        report["prep"] = {
            "image_warnings": prepped["image"]["warnings"],
            "shapes_cell_order": prepped["shapes"]["cell_order"],
            "cells_without_outline": prepped["shapes"]["cells_without_outline"],
            "hlod_rnas": prepped["points"]["n_rnas"],
            "expression": prepped["expression"],
        }
    report["total_s"] = round(time.time() - t0)
    return report


def convert_with_retries(src: str, out_dir: str, threads: int, skip_prep: bool,
                         retries: int) -> dict:
    """The input is a GCS fuse mount; a dropped read (OSError) is retried after a
    pause rather than failing the tissue."""
    for attempt in range(retries + 1):
        try:
            report = convert_one(src, out_dir, threads, skip_prep)
            report["attempts"] = attempt + 1
            return report
        except OSError:
            partial = Path(out_dir) / f".{uuid_of(Path(src))}.zarr.partial"
            shutil.rmtree(partial, ignore_errors=True)
            if attempt == retries:
                raise
            time.sleep(120 * (attempt + 1))


# --- manifest ---

def write_manifest(src_manifest: Path, out_dir: Path, sources: list[Path]) -> None:
    manifest = json.loads(src_manifest.read_text())
    for src in sources:
        entry = manifest.get(uuid_of(src))
        if entry is None:
            log.warning("%s has no manifest entry", uuid_of(src))
            continue
        # Channel labels must match the image's, which dedupe_labels made unique.
        attrs = json.loads((src / "0" / ".zattrs").read_text())
        image_labels = dedupe_labels([c.get("label") or f"Channel {i}"
                                      for i, c in enumerate(attrs["omero"]["channels"])])
        manifest_labels = [c.get("label") for c in entry.get("channels", [])]
        deduped = dedupe_labels(manifest_labels)
        if deduped != manifest_labels and set(deduped) <= set(image_labels):
            for ch, label in zip(entry["channels"], deduped):
                ch["label"] = label
    for entry in manifest.values():
        entry["dataSourceType"] = "spatialData"
    path = out_dir / MANIFEST
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(manifest, indent=2))
    os.replace(tmp, path)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("sources", nargs="+", type=Path, help="<uuid>-spatial-viz.zarr stores")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--manifest", type=Path, required=True, help="input tissue-set-manifest.json")
    # 8 jobs x 24 threads, then 3 x 8, took the input fuse mount down: one tissue at a time.
    ap.add_argument("--jobs", type=int, default=1, help="tissues converted at once")
    ap.add_argument("--threads", type=int, default=8, help="dask threads per tissue")
    ap.add_argument("--retries", type=int, default=2, help="retries per tissue on I/O errors")
    ap.add_argument("--skip-existing", action="store_true",
                    help="leave tissues whose <uuid>.zarr already has its points.zarr sidecar")
    ap.add_argument("--skip-prep", action="store_true")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")

    args.out.mkdir(parents=True, exist_ok=True)
    write_manifest(args.manifest, args.out, args.sources)
    todo = [s for s in args.sources if not (
        args.skip_existing
        and (args.out / f"{uuid_of(s)}.zarr" / "points" / POINTS / "points.zarr").exists())]
    log.info("%d tissues to convert (%d skipped)", len(todo), len(args.sources) - len(todo))

    reports_path = args.out.parent / "convert_reports.jsonl"
    failed = []
    with ProcessPoolExecutor(max_workers=args.jobs) as pool:
        futures = {pool.submit(convert_with_retries, str(s), str(args.out), args.threads,
                               args.skip_prep, args.retries): s
                   for s in todo}
        for fut in as_completed(futures):
            src = futures[fut]
            try:
                report = fut.result()
                log.info("done %s in %ss", report["uuid"], report["total_s"])
            except Exception as e:
                failed.append(uuid_of(src))
                report = {"uuid": uuid_of(src), "src": str(src), "error": repr(e),
                          "traceback": traceback.format_exc()}
                log.error("FAILED %s: %r", uuid_of(src), e)
            with open(reports_path, "a") as f:
                f.write(json.dumps(report, default=str) + "\n")
    if failed:
        log.error("failed: %s", ", ".join(failed))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
