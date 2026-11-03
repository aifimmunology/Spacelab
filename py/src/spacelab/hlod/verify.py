"""Structural and statistical checks a store must pass before it is published."""

import math

import numpy as np

from .build import FORMAT_VERSION
from .hilbert import quantize, xy2d
from .read import Store


def ks_2samp(a: np.ndarray, b: np.ndarray) -> tuple[float, float]:
    """Two-sample Kolmogorov-Smirnov statistic and asymptotic p-value
    (Numerical Recipes' kstwo), so verify needs no scipy."""
    a = np.sort(a)
    b = np.sort(b)
    both = np.concatenate([a, b])
    cdf_a = np.searchsorted(a, both, side="right") / a.size
    cdf_b = np.searchsorted(b, both, side="right") / b.size
    d = float(np.abs(cdf_a - cdf_b).max())
    en = math.sqrt(a.size * b.size / (a.size + b.size))
    lam = (en + 0.12 + 0.11 / en) * d
    if lam < 1e-3:
        return d, 1.0
    p = 2 * sum((-1) ** (j - 1) * math.exp(-2 * j * j * lam * lam) for j in range(1, 101))
    return d, float(min(max(p, 0.0), 1.0))


class Report:
    def __init__(self):
        self.failures: list[str] = []
        self.notes: list[str] = []

    def check(self, ok: bool, msg: str):
        if not ok:
            self.failures.append(msg)

    @property
    def ok(self) -> bool:
        return not self.failures


def verify(path: str, roi_samples: int = 50, seed: int = 7, ks_p: float = 0.001,
           binomial_sd: float = 4.0) -> Report:
    store = Store(path)
    rep = Report()
    a = store.attrs
    rep.check(a.get("format_version") == FORMAT_VERSION, f"format_version {a.get('format_version')}")
    K, g, dmax, P = store.K, store.g, store.Dmax, store.P
    n = store.n_rows
    G = len(store.genes)
    go, lo = store.gene_offsets, store.level_offsets
    rep.check(go.shape == (G + 1,) and go[0] == 0, "gene_offsets shape/start")
    rep.check(bool((np.diff(go) >= 0).all()), "gene_offsets not monotone")
    rep.check(store.root["coords"].shape == (n, 2), "coords rows != gene_offsets[G]")
    rep.check(lo.shape == (G, dmax + 2), "level_offsets shape")
    for c in store.columns:
        rep.check(store.root[c].shape[0] == n, f"column {c} has the wrong length")

    if "original_index" in store.root:
        orig = store.root["original_index"][:]
        rep.check(bool((np.sort(orig) == np.arange(n, dtype=orig.dtype)).all()),
                  "original_index is not a permutation: some input row is missing or repeated")
        del orig

    ext = store.extent
    B = store.B
    cell_index = store.root["index/cell_index"][:].astype(np.int64)
    use_binomial = a.get("hash", {}).get("key") == "transcript_id"
    rows_per_level = np.zeros(dmax + 1, dtype=np.int64)
    for gi, name in enumerate(store.genes):
        s, e = int(go[gi]), int(go[gi + 1])
        ng = e - s
        rel = lo[gi] - s
        rep.check(lo[gi, 0] == s and lo[gi, -1] == e, f"{name}: level_offsets don't span the gene")
        rep.check(bool((np.diff(rel) >= 0).all()), f"{name}: level_offsets not monotone")
        rows_per_level += np.diff(rel)
        xy = store.read_rows("coords", s, e)
        h = xy2d(K, quantize(xy[:, 0], ext.x0, ext.size, K), quantize(xy[:, 1], ext.y0, ext.size, K))
        prev_f = 0.0
        for d in range(dmax + 1):
            ls, le = int(rel[d]), int(rel[d + 1])
            hd = h[ls:le]
            rep.check(bool((np.diff(hd.astype(np.int64)) >= 0).all()),
                      f"{name} level {d}: h not sorted")
            block = cell_index[gi, B[d]:B[d + 1]]
            rep.check(block[0] == ls and block[-1] == le,
                      f"{name} level {d}: cell_index block disagrees with level_offsets")
            rep.check(bool((np.diff(block) >= 0).all()), f"{name} level {d}: cell_index not monotone")
            m = d + g
            expect = np.repeat(np.arange(4 ** m), np.diff(block))
            got = (hd >> np.uint32(2 * (K - m))).astype(np.int64)
            rep.check(expect.size == got.size and bool((expect == got).all()),
                      f"{name} level {d}: rows outside the cell cell_index assigns them")
            f = store.fraction(d, ng)
            if use_binomial and ng:
                p = f - prev_f
                sd = math.sqrt(ng * p * (1 - p))
                rep.check(abs((le - ls) - ng * p) <= binomial_sd * sd + 1,
                          f"{name} level {d}: {le - ls} rows, expected {ng * p:.0f} ± {sd:.0f}")
            prev_f = f
        # A level prefix that is a real subsample should look like the whole gene.
        for d in range(dmax):
            k = int(rel[d + 1])
            if 1000 <= k < ng:
                for axis, label in ((0, "x"), (1, "y")):
                    _, p = ks_2samp(xy[:k, axis], xy[:, axis])
                    rep.check(p > ks_p, f"{name} levels 0..{d}: KS on {label} p={p:.2g}")

    rep.notes.append(f"rows per level: {rows_per_level.tolist()}")
    rep.notes.append(f"index bytes per gene: {cell_index.shape[1] * 4 + (dmax + 2) * 8 + 8:,}")
    if cell_index.size:
        rep.notes.append(f"largest cell: {int(np.diff(cell_index, axis=1).max()):,} rows")

    rng = np.random.default_rng(seed)
    if G and roi_samples:
        for i in range(roi_samples):
            gi = int(rng.integers(G))
            gene = store.gene(gi)
            box = _random_box(rng, ext, i)
            got = gene.roi(*box, exact=True)
            xy = gene.coords()
            want = xy[(xy[:, 0] >= box[0]) & (xy[:, 0] <= box[2])
                      & (xy[:, 1] >= box[1]) & (xy[:, 1] <= box[3])]
            gx = np.stack([got.column("x").to_numpy(), got.column("y").to_numpy()], axis=1)
            same = gx.shape == want.shape and bool(
                (gx[np.lexsort(gx.T)] == want[np.lexsort(want.T)]).all())
            rep.check(same, f"roi {box} on {gene.name}: {len(gx)} rows, brute force {len(want)}")
    return rep


def _random_box(rng, ext, i: int):
    """Mostly in-extent boxes of varied size, with every 10th smaller than a
    deep cell and every 7th wholly outside the extent."""
    if i % 7 == 6:
        x = ext.x0 + ext.size * (1.5 + rng.random())
        return (x, ext.y0, x + ext.size * 0.1, ext.y0 + ext.size * 0.1)
    scale = 1e-4 if i % 10 == 9 else rng.uniform(0.01, 0.6)
    w = ext.size * scale
    x = ext.x0 + rng.uniform(-0.05, 1.0) * ext.size
    y = ext.y0 + rng.uniform(-0.05, 1.0) * ext.size
    return (x, y, x + w, y + w * rng.uniform(0.5, 2.0))
