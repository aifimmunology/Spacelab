"""Validate the committed synthetic fixture against the app's on-disk contract.

Guards against fixture rot: if tests/fixtures/synthetic-data/ is regenerated
(or the contract in tests/fixtures/FIXTURE_CONTRACT.md evolves), these
invariants must keep holding or the server tests, e2e suite, and CI smoke test
would silently degrade.
"""

import json
from pathlib import Path

import numpy as np
import pytest
import zarr

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "synthetic-data"
MAX_FIXTURE_MB = 10


@pytest.fixture(scope="module")
def manifest() -> dict:
    return json.loads((FIXTURE / "tissue-set-manifest.json").read_text())


def tissue_roots(manifest: dict) -> list[Path]:
    return [FIXTURE / f"{uuid}-spatial-viz.zarr" for uuid in manifest]


def test_fixture_exists_and_is_committed_size(manifest):
    assert FIXTURE.is_dir()
    total_mb = sum(f.stat().st_size for f in FIXTURE.rglob("*") if f.is_file()) / 1e6
    assert total_mb < MAX_FIXTURE_MB, (
        f"fixture grew to {total_mb:.1f} MB (cap {MAX_FIXTURE_MB} MB) — keep it small, it is committed"
    )


def test_manifest_keys_match_on_disk_dirs(manifest):
    assert isinstance(manifest, dict) and len(manifest) >= 2
    for uuid in manifest:
        assert (FIXTURE / f"{uuid}-spatial-viz.zarr").is_dir(), uuid
    # no orphan tissue dirs either
    on_disk = {p.name for p in FIXTURE.glob("*-spatial-viz.zarr")}
    assert on_disk == {f"{uuid}-spatial-viz.zarr" for uuid in manifest}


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
    for uuid in manifest:
        root = FIXTURE / f"{uuid}-spatial-viz.zarr"
        panel = json.loads((root / "gene_panel.json").read_text())
        assert "panel" in panel["payload"] and "chemistry" in panel["payload"]
        assert (root / "thumbnail.png").stat().st_size > 0
        assistant = json.loads((root / "assistant-metadata.json").read_text())
        assert assistant["schemaVersion"] == 1
        assert assistant["dataset"]["id"] == uuid
        assert assistant["cells"]["expressionSemantics"]["rawCounts"] is True
