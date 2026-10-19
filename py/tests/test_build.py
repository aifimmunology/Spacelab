import json
import math
import os

import numpy as np
import pytest
import zarr

from spacelab.hlod import open as hlod_open
from spacelab.hlod.build import BuildError, assign_levels, build, choose_dmax
from spacelab.hlod.hilbert import quantize, xy2d
from spacelab.hlod.verify import verify

from conftest import BUILD_ARGS, SIZES, make_section


def test_verify_passes(store_path):
    rep = verify(store_path, roi_samples=50, seed=7)
    assert rep.ok, rep.failures


def test_attrs_and_layout(store_path, section):
    s = hlod_open(store_path)
    a = s.attrs
    assert a["format"] == "hilbert-lod-points" and a["format_version"] == 1
    assert a["genes"] == sorted(a["genes"]) == ["BIG", "DUP", "MID", "SMALL"]
    assert a["Dmax"] == choose_dmax(np.array(list(SIZES.values())), a["P"]) == 5
    assert a["columns"] == ["qv", "cell_id"] and a["categories"] == {"cell_id": "cell_id_categories"}
    assert s.n_rows == section.num_rows
    meta = json.load(open(os.path.join(store_path, "coords", "zarr.json")))
    shard = meta["codecs"][0]
    assert shard["name"] == "sharding_indexed"
    assert shard["configuration"]["chunk_shape"] == [16384, 2]
    assert [c["name"] for c in shard["configuration"]["codecs"]] == ["bytes"]
    assert meta["chunk_grid"]["configuration"]["chunk_shape"] == [4194304, 2]


def test_every_row_once(store_path):
    orig = zarr.open_group(store_path, mode="r")["original_index"][:]
    assert (np.sort(orig) == np.arange(orig.size)).all()


def test_columns_follow_rows(store_path, section):
    s = hlod_open(store_path)
    orig = s.root["original_index"][:]
    qv = section.column("qv").to_numpy()
    assert (s.root["qv"][:] == qv[orig]).all()
    cells = np.array(section.column("cell_id").to_pylist(), dtype=object)
    g = s.gene("MID")
    t = g.table(columns=["cell_id"])
    assert t.column("cell_id").to_pylist() == cells[orig[g.start:g.end]].tolist()
    x = section.column("x").to_numpy()
    assert (g.coords()[:, 0] == x[orig[g.start:g.end]]).all()


def test_h_sorted_and_cells_contiguous(store_path):
    s = hlod_open(store_path)
    for name in s.genes:
        g = s.gene(name)
        xy = g.coords()
        h = xy2d(s.K, quantize(xy[:, 0], s.extent.x0, s.extent.size, s.K),
                 quantize(xy[:, 1], s.extent.y0, s.extent.size, s.K))
        rel = g.level_offsets - g.start
        for d in range(s.Dmax + 1):
            hd = h[rel[d]:rel[d + 1]].astype(np.int64)
            assert (np.diff(hd) >= 0).all()
            block = g.cell_index[s.B[d]:s.B[d + 1]]
            shift = 2 * (s.K - (d + s.g))
            for c in np.flatnonzero(np.diff(block))[:50]:
                assert ((hd[block[c] - rel[d]:block[c + 1] - rel[d]] >> shift) == c).all()


def test_level_sizes_binomial(store_path):
    s = hlod_open(store_path)
    for name in ("BIG", "MID"):
        g = s.gene(name)
        n = len(g)
        sizes = np.diff(g.level_offsets)
        prev = 0.0
        for d in range(s.Dmax + 1):
            f = s.fraction(d, n)
            p = f - prev
            sd = math.sqrt(n * p * (1 - p))
            assert abs(sizes[d] - n * p) <= 4 * sd + 1, (name, d)
            prev = f


def test_small_gene_all_in_level0(store_path):
    g = hlod_open(store_path).gene("SMALL")
    sizes = np.diff(g.level_offsets)
    assert sizes[0] == 500 and sizes[1:].sum() == 0


def test_deterministic(tmp_path):
    t = make_section(seed=3, sizes={"A": 3000, "B": 40_000})
    for out in ("a.zarr", "b.zarr"):
        build(t, str(tmp_path / out), log=lambda _: None, P=2000, **BUILD_ARGS)
    for arr in ("coords", "index/cell_index", "qv"):
        a = zarr.open_group(str(tmp_path / "a.zarr"))[arr][:]
        b = zarr.open_group(str(tmp_path / "b.zarr"))[arr][:]
        assert a.tobytes() == b.tobytes(), arr


def test_hash_without_id_puts_duplicates_together(tmp_path):
    t = make_section(seed=4, sizes={"A": 1000}, dup_pairs=30_000)
    out = str(tmp_path / "noid.zarr")
    build(t, out, log=lambda _: None, P=5000, **{**BUILD_ARGS, "id_col": None})
    s = hlod_open(out)
    assert s.attrs["hash"]["key"] == "gene_xy"
    g = s.gene("DUP")
    xy = g.coords()
    level = np.searchsorted(g.level_offsets - g.start, np.arange(len(g)), side="right") - 1
    key = xy.view(np.uint64).ravel()  # (x, y) float32 pair as one 64-bit value
    order = np.argsort(key, kind="stable")
    k, lv = key[order], level[order]
    same = k[1:] == k[:-1]
    assert same.sum() == 30_000 and (lv[1:][same] == lv[:-1][same]).all()
    assert verify(out, roi_samples=10).ok


def test_assign_levels_full_level_takes_every_row():
    r = np.array([0, 2 ** 63, 2 ** 64 - 1], dtype=np.uint64)
    assert assign_levels(r, n_gene=100, P=200, dmax=3).tolist() == [0, 0, 0]
    assert assign_levels(r, n_gene=800, P=200, dmax=3).max() <= 1


def test_index_location_start(tmp_path):
    t = make_section(seed=5, sizes={"A": 20_000}, dup_pairs=0)
    out = str(tmp_path / "start.zarr")
    build(t, out, log=lambda _: None, P=1000, index_location="start", chunk=1024, shard=4096,
          **BUILD_ARGS)
    meta = json.load(open(os.path.join(out, "coords", "zarr.json")))
    assert meta["codecs"][0]["configuration"]["index_location"] == "start"
    assert verify(out, roi_samples=10).ok


def test_rejects_bad_args(section, tmp_path):
    with pytest.raises(BuildError):
        build(section, str(tmp_path / "x.zarr"), chunk=1000, shard=2500, **BUILD_ARGS)
    with pytest.raises(BuildError):
        build(section, str(tmp_path / "x.zarr"), **{**BUILD_ARGS, "columns": ["coords"]})
