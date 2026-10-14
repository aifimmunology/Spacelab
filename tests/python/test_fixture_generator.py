"""Validate the generated synthetic fixture against the app's on-disk contract.

Guards against fixture rot: tests/fixtures/synthetic-data/ is generated (not
committed) by tests/fixtures/generate_fixture.py, and if the generator or the
contract in tests/fixtures/FIXTURE_CONTRACT.md evolves, these invariants must
keep holding or the e2e suite and CI smoke test would silently degrade. The
fixture is generated here when it is missing.
"""

import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest
import zarr

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
FIXTURE = FIXTURES / "synthetic-data"
MAX_FIXTURE_MB = 10


def store_name(uuid: str, entry: dict) -> str:
    """SpatialData stores are `<key>.zarr`; the allen format keeps `<key>-spatial-viz.zarr`."""
    return f"{uuid}.zarr" if is_spatialdata(entry) else f"{uuid}-spatial-viz.zarr"


@pytest.fixture(scope="module")
def manifest() -> dict:
    if not (FIXTURE / "tissue-set-manifest.json").exists():
        subprocess.run([sys.executable, str(FIXTURES / "generate_fixture.py")], check=True)
    return json.loads((FIXTURE / "tissue-set-manifest.json").read_text())


def is_spatialdata(entry: dict) -> bool:
    return entry.get("dataSourceType") == "spatialData"


def tissue_roots(manifest: dict) -> list[Path]:
    """The allen-format tissues: everything the per-format checks below read."""
    return [
        FIXTURE / f"{uuid}-spatial-viz.zarr"
        for uuid, entry in manifest.items()
        if not is_spatialdata(entry)
    ]


def spatialdata_roots(manifest: dict) -> list[Path]:
    return [
        FIXTURE / f"{uuid}-spatial-viz.zarr"
        for uuid, entry in manifest.items()
        if is_spatialdata(entry)
    ]


def zarr_json(path: Path) -> dict:
    return json.loads((path / "zarr.json").read_text())


def test_fixture_exists_and_is_small(manifest):
    assert FIXTURE.is_dir()
    total_mb = sum(f.stat().st_size for f in FIXTURE.rglob("*") if f.is_file()) / 1e6
    assert total_mb < MAX_FIXTURE_MB, (
        f"fixture grew to {total_mb:.1f} MB (cap {MAX_FIXTURE_MB} MB) — keep it small: "
        "every CI run generates it and mounts it into the app"
    )


def test_manifest_keys_match_on_disk_dirs(manifest):
    assert isinstance(manifest, dict) and len(manifest) >= 2
    for uuid, entry in manifest.items():
        assert (FIXTURE / store_name(uuid, entry)).is_dir(), uuid
    # no orphan tissue dirs either
    on_disk = {p.name for p in FIXTURE.glob("*.zarr")}
    assert on_disk == {store_name(uuid, entry) for uuid, entry in manifest.items()}


def test_manifest_entries_have_landing_page_fields(manifest):
    for uuid, entry in manifest.items():
        assert entry.get("majorLabel"), uuid
        assert isinstance(entry.get("filterableMetadata"), dict), uuid


def test_image_pyramid_contract(manifest):
    for root in tissue_roots(manifest):
        grp = zarr.open_group(str(root / "0"), mode="r")
        attrs = grp.attrs.asdict()
        ms = attrs["multiscales"][0]
        paths = [d["path"] for d in ms["datasets"]]
        assert len(paths) >= 2, "need a real pyramid"
        omero_channels = attrs["omero"]["channels"]
        assert len(omero_channels) >= 1
        for ch in omero_channels:
            assert {"label", "window"} <= set(ch)
        for p in paths:
            arr = grp[p]
            # 5-D TCZYX uint16, viv-compatible tiles
            assert arr.ndim == 5 and arr.shape[0] == 1 and arr.shape[2] == 1, arr.shape
            assert arr.shape[1] == len(omero_channels)
            assert arr.dtype == np.uint16
            assert arr.chunks[-1] <= 256 and arr.chunks[-2] <= 256
        # level 0 must not be blank (the e2e canvas heuristic depends on it)
        level0 = grp[paths[0]][0, 0, 0]
        assert level0.max() > 1000 and level0.std() > 100


def test_cells_contract(manifest):
    for root in tissue_roots(manifest):
        grp = zarr.open_group(str(root / "cells"), mode="r")
        attrs = grp.attrs.asdict()
        assert attrs["major_version"] == 6
        n_cells = attrs["number_cells"]
        offset = attrs["polygon_offset"]
        assert offset % 2 == 0 and offset >= 8

        verts = grp["uns/polygon_vertices"]
        assert verts.dtype == np.float32
        assert verts.shape == (n_cells * offset,)
        flat = verts[:]
        assert np.isfinite(flat).all()
        # rings are closed: last vertex equals first for every cell
        per_cell = flat.reshape(n_cells, offset)
        assert np.allclose(per_cell[:, :2], per_cell[:, -2:])

        # dropdown options exist as obs columns
        for col in attrs["annotation_dropdown_options"]:
            if col == "None":
                continue
            assert f"obs/{col}" in grp or f"obs/{col}" in grp, col

        codes = grp["obs/cell_type/codes"]
        cats = grp["obs/cell_type"].attrs["categories"]
        assert codes.shape == (n_cells,)
        assert int(codes[:].max()) < len(cats)
        assert int(codes[:].min()) >= 0

        score = grp["obs/score"]
        assert score.shape == (n_cells,) and score.dtype == np.float32

        x = grp["X"]
        assert x.shape == (n_cells, len(attrs["X_gene_names"]))


def test_transcripts_contract(manifest):
    for root in tissue_roots(manifest):
        grp = zarr.open_group(str(root / "transcripts"), mode="r")
        attrs = grp.attrs.asdict()
        assert attrs["major_version"] == 5
        genes = grp["positions"].attrs["gene_names"]
        assert len(genes) == attrs["number_genes"]

        total = 0
        for i in range(len(genes)):
            pos = grp[f"positions/{i}"]
            q = grp[f"q_scores/{i}"]
            assert pos.ndim == 2 and pos.shape[1] == 2, "positions must be (N, 2)"
            assert pos.dtype == np.float32
            assert q.shape == (pos.shape[0],)
            if q.shape[0]:
                # the app's default quality threshold is 30 — points below it never render
                assert float(q[:].min()) >= 30
            total += pos.shape[0]
        assert total == attrs["number_rnas"]


def test_density_csr_contract(manifest):
    for root in tissue_roots(manifest):
        grp = zarr.open_group(str(root / "transcripts"), mode="r")
        density = grp["density/gene"]
        attrs = density.attrs.asdict()
        rows, cols = attrs["rows"], attrs["cols"]
        genes = attrs["gene_names"]
        indptr = density["indptr"][:]
        indices = density["indices"][:]
        data = density["data"][:]

        assert indptr.dtype == np.int32 and indices.dtype == np.int32
        assert indptr.shape == (len(genes) * rows + 1,)
        assert indptr[0] == 0
        assert (np.diff(indptr) >= 0).all(), "indptr must be monotonic"
        assert indptr[-1] == indices.shape[0] == data.shape[0]
        if indices.size:
            assert indices.min() >= 0 and indices.max() < cols
            assert data.min() >= 1


def test_supporting_files_exist(manifest):
    for root in tissue_roots(manifest):
        panel = json.loads((root / "gene_panel.json").read_text())
        assert "panel" in panel["payload"] and "chemistry" in panel["payload"]
        assert (root / "thumbnail.png").stat().st_size > 0


def test_fixture_covers_both_formats(manifest):
    # the e2e suite runs every data-layer journey on one tissue of each format
    assert tissue_roots(manifest) and spatialdata_roots(manifest)


def test_spatialdata_store_contract(manifest):
    """The SpatialData tissue is a real scverse store (see FIXTURE_CONTRACT.md):
    zarr v3 with consolidated metadata — the app can't list directories over HTTP —
    one element of each kind, joined by cell_id, and no prep sidecars."""
    for root in spatialdata_roots(manifest):
        meta = zarr_json(root)["consolidated_metadata"]["metadata"]
        for element in (
            "images/morphology",
            "shapes/cell_boundaries",
            "points/transcripts",
            "tables/table",
        ):
            assert element in meta, element

        image = meta["images/morphology"]["attributes"]
        multiscales = image.get("multiscales") or image["ome"]["multiscales"]
        assert len(multiscales[0]["datasets"]) >= 2, "need a real pyramid"

        assert (root / "shapes/cell_boundaries/shapes.parquet").stat().st_size > 0
        assert (root / "points/transcripts/points.parquet").stat().st_size > 0
        assert not (root / "shapes/cell_boundaries/shapes.zarr").exists(), "no prep sidecars"
        assert not (root / "points/transcripts/points.zarr").exists(), "no prep sidecars"

        table = meta["tables/table"]["attributes"]
        assert table["region"] == "cell_boundaries" and table["instance_key"] == "cell_id"
        assert (root / "images/thumbnail.png").stat().st_size > 0


def _n_cells(root: Path, entry: dict) -> int:
    if is_spatialdata(entry):
        meta = zarr_json(root)["consolidated_metadata"]["metadata"]
        return meta["tables/table/obs/cell_type/codes"]["shape"][0]
    return zarr.open_group(str(root / "cells"), mode="r").attrs["number_cells"]


def test_alt_segmentations_contract(manifest):
    """Every tissue carries a flat alternative segmentation the app can load and
    color: a zarr v2 group of fixed-stride closed rings, one per cell in cell order
    (so as many as obs rows)."""
    for uuid, entry in manifest.items():
        root = FIXTURE / store_name(uuid, entry)
        segmentations = entry.get("segmentations")
        assert segmentations, f"{uuid}: the e2e suite expects an alternative segmentation"
        base = root / ("shapes/cell_boundaries" if is_spatialdata(entry) else "cells/uns")
        for seg in segmentations:
            assert seg["label"] and seg["path"], seg
            group = zarr.open_group(str(base / seg["path"]), mode="r")
            offset = group.attrs["polygon_offset"]
            rings = group["polygon_vertices"][:].reshape(-1, offset // 2, 2)
            assert len(rings) == _n_cells(root, entry), uuid
            assert (rings[:, 0] == rings[:, -1]).all(), "rings are closed"
            distinct = {len(np.unique(r, axis=0)) for r in rings}
            assert len(distinct) > 1, "vertex counts vary, like real segmentations"
