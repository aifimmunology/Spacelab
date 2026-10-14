import importlib.util
import json
from pathlib import Path

import numpy as np
import pytest
import zarr

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "geojson_to_flat_zarr.py"
_spec = importlib.util.spec_from_file_location("geojson_to_flat_zarr", SCRIPT)
g2z = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(g2z)


def ring(n_distinct: int, x0: float = 0.0) -> list[list[float]]:
    """A closed ring with n_distinct vertices (n_distinct + 1 coordinates)."""
    angle = 2 * np.pi * np.arange(n_distinct) / n_distinct
    pts = [[x0 + float(np.cos(a)), float(np.sin(a))] for a in angle]
    return pts + [pts[0]]


def polygon(coords):
    return {"type": "Polygon", "coordinates": [coords]}


def write_geojson(path: Path, geometries, kind="GeometryCollection"):
    if kind == "GeometryCollection":
        doc = {"type": kind, "geometries": geometries}
    else:
        doc = {
            "type": kind,
            "features": [{"type": "Feature", "geometry": g, "properties": {}} for g in geometries],
        }
    path.write_text(json.dumps(doc))
    return path


def convert(tmp_path, geometries, kind="GeometryCollection", **kw):
    src = write_geojson(tmp_path / "seg.geojson", geometries, kind)
    rings, _ = g2z.load_rings(src)
    lengths = np.array([len(r) for r in rings if r is not None])
    stride = g2z.choose_stride(lengths, kw.get("percentile", 100.0), kw.get("max_vertices", 64))
    out = tmp_path / "seg"
    g2z.write_group(out, rings, stride)
    grp = zarr.open_group(str(out), "r")
    off = grp.attrs["polygon_offset"]
    return grp["polygon_vertices"][:].reshape(-1, off // 2, 2), off, rings


@pytest.mark.parametrize("kind", ["GeometryCollection", "FeatureCollection"])
def test_pads_short_rings_with_closing_vertex(tmp_path, kind):
    geoms = [polygon(ring(5)), polygon(ring(9))]
    a, off, rings = convert(tmp_path, geoms, kind)
    assert off == 2 * 10  # longest closed ring: 9 distinct + closing
    assert a.shape == (2, 10, 2)
    np.testing.assert_allclose(a[0, :6], rings[0], atol=1e-6)
    assert (a[0, 6:] == a[0, 0]).all()
    np.testing.assert_allclose(a[1], rings[1], atol=1e-6)


def test_resamples_long_rings_keeping_first_and_closing(tmp_path):
    geoms = [polygon(ring(8)), polygon(ring(100))]
    a, off, rings = convert(tmp_path, geoms, max_vertices=16)
    assert off == 32
    np.testing.assert_allclose(a[1, 0], rings[1][0], atol=1e-6)
    np.testing.assert_allclose(a[1, -1], rings[1][-1], atol=1e-6)
    # every output vertex is a real vertex of the source ring
    src = {tuple(np.float32(p)) for p in rings[1]}
    assert all(tuple(p) in src for p in a[1])


def test_percentile_stride_ignores_outliers():
    lengths = np.array([10] * 999 + [150])
    assert g2z.choose_stride(lengths, 99.0, 64) == 10
    assert g2z.choose_stride(lengths, 100.0, 64) == 64
    assert g2z.choose_stride(np.array([2]), 100.0, 64) == g2z.MIN_VERTICES


def test_unclosed_ring_gets_closed(tmp_path):
    open_ring = ring(5)[:-1]
    a, _, rings = convert(tmp_path, [polygon(open_ring)])
    assert (a[0, -1] == a[0, 0]).all()
    assert len(rings[0]) == 6


def test_null_geometry_keeps_cell_order_as_nan(tmp_path):
    a, _, _ = convert(tmp_path, [polygon(ring(5)), None, polygon(ring(5, x0=10))])
    assert a.shape[0] == 3
    assert np.isnan(a[1]).all()
    assert not np.isnan(a[0]).any() and a[2, 0, 0] > 5


def test_multipolygon_is_rejected(tmp_path):
    src = write_geojson(
        tmp_path / "m.geojson", [{"type": "MultiPolygon", "coordinates": [[ring(5)]]}]
    )
    with pytest.raises(ValueError, match="MultiPolygon"):
        g2z.load_rings(src)


def test_chunking_across_cell_boundaries(tmp_path, monkeypatch):
    monkeypatch.setattr(g2z, "CELLS_PER_CHUNK", 4)
    geoms = [polygon(ring(5 + i % 3, x0=float(i))) for i in range(11)]
    a, _, rings = convert(tmp_path, geoms)
    for i, r in enumerate(rings):
        np.testing.assert_allclose(a[i, : len(r)], r, atol=1e-5)
