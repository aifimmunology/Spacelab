import numpy as np

from spacelab.hlod import open as hlod_open
from spacelab.hlod.cells import Extent, Range, cells_in_box, coalesce
from spacelab.hlod.hilbert import xy2d_scalar
from spacelab.hlod.verify import ks_2samp


def brute(xy, box):
    m = (xy[:, 0] >= box[0]) & (xy[:, 0] <= box[2]) & (xy[:, 1] >= box[1]) & (xy[:, 1] <= box[3])
    return xy[m]


def sorted_rows(a):
    return a[np.lexsort(a.T)]


def test_roi_matches_brute_force(store_path):
    s = hlod_open(store_path)
    rng = np.random.default_rng(11)
    e = s.extent
    deep = e.size / 2 ** (s.Dmax + s.g)
    boxes = [
        (1990, 1490, 2010, 1510),                         # inside the hotspot
        (100, 100, 100 + deep / 4, 100 + deep / 4),      # smaller than a cell
        (e.x0 + e.size / 2 - 5, 10, e.x0 + e.size / 2 + 5, 4000),  # straddles the top split
        (e.x0 - 100, e.y0 - 100, e.x0 + 50, e.y0 + 50),  # partly outside
        (e.x0 + 2 * e.size, 0, e.x0 + 3 * e.size, 10),   # wholly outside
    ]
    for _ in range(45):
        x, y = rng.uniform(0, 8000), rng.uniform(0, 5000)
        w = rng.uniform(1, 3000)
        boxes.append((x, y, x + w, y + rng.uniform(1, 3000)))
    for name in ("BIG", "MID", "SMALL", "DUP"):
        g = s.gene(name)
        xy = g.coords()
        for box in boxes:
            t = g.roi(*box)
            got = np.stack([t.column("x").to_numpy(), t.column("y").to_numpy()], axis=1)
            want = brute(xy, box)
            assert got.shape == want.shape, (name, box)
            assert (sorted_rows(got) == sorted_rows(want)).all()
    assert g.roi(*boxes[4]).num_rows == 0


def test_roi_reads_only_the_region(store_path):
    s = hlod_open(store_path)
    g = s.gene("BIG")
    # Away from the hotspot: a coarse level's cell around it is mostly hotspot.
    rows = sum(e - st for st, e in g.roi_ranges(6000, 4000, 6400, 4400))
    assert rows < len(g) * 0.05


def test_store_roi_has_gene_column(store_path):
    s = hlod_open(store_path)
    t = s.roi(1900, 1400, 2100, 1600, columns=["qv"])
    assert set(t.column("gene").to_pylist()) <= set(s.genes)
    assert t.num_rows == sum(s.gene(n).roi(1900, 1400, 2100, 1600).num_rows for n in s.genes)
    assert "qv" in t.column_names


def test_level_prefix_is_unbiased(store_path):
    s = hlod_open(store_path)
    g = s.gene("BIG")
    full = g.coords()
    for d in range(s.Dmax):
        sub = g.coords(levels=d)
        assert len(sub) == g.level_offsets[d + 1] - g.start
        assert abs(len(sub) / len(full) - s.fraction(d, len(full))) < 0.01
        for axis in (0, 1):
            assert ks_2samp(sub[:, axis], full[:, axis])[1] > 0.001
    assert len(g.coords(levels=s.Dmax)) == len(full)


def test_cells_in_box_brute_force():
    rng = np.random.default_rng(5)
    ext = Extent(10.0, -5.0, 100.0)
    for _ in range(200):
        depth = int(rng.integers(0, 6))
        n = 1 << depth
        x0, y0 = rng.uniform(-20, 120, 2)
        box = (x0, y0, x0 + rng.uniform(0, 60), y0 + rng.uniform(0, 60))
        got = cells_in_box(box, depth, ext).tolist()
        cs = ext.size / n
        want = set()
        if not (box[2] < ext.x0 or box[3] < ext.y0 or box[0] > ext.x0 + ext.size
                or box[1] > ext.y0 + ext.size):
            for i in range(n):
                for j in range(n):
                    cx0, cy0 = ext.x0 + i * cs, ext.y0 + j * cs
                    hit_x = box[0] < cx0 + cs and box[2] >= cx0 or (i == n - 1 and box[0] >= cx0)
                    hit_y = box[1] < cy0 + cs and box[3] >= cy0 or (j == n - 1 and box[1] >= cy0)
                    if hit_x and hit_y:
                        want.add(xy2d_scalar(depth, i, j) if depth else 0)
        assert got == sorted(want), (depth, box)


def test_coalesce():
    rs = [Range(0, 10, [1]), Range(15, 20, [2]), Range(100, 120, [5]), Range(121, 130, [6])]
    out = coalesce(rs, max_gap_rows=5)
    assert [(r.start, r.end, r.cells) for r in out] == [(0, 20, [1, 2]), (100, 130, [5, 6])]
    assert len(coalesce(rs, max_gap_rows=4)) == 3
