"""Synthetic section: genes of 500, 50k and 5M transcripts with a dense hotspot,
a stable transcript_id, two extra columns, and a gene of duplicate (x, y) pairs."""

import numpy as np
import pyarrow as pa
import pytest

from spacelab.hlod.build import build

SIZES = {"SMALL": 500, "MID": 50_000, "BIG": 5_000_000}
DUP_PAIRS = 2_000
EXTENT = (0.0, 0.0, 8000.0, 5000.0)


def _points(rng, n):
    """70% uniform, 30% in a tight hotspot."""
    hot = int(n * 0.3)
    x = np.concatenate([rng.uniform(EXTENT[0], EXTENT[2], n - hot), rng.normal(2000, 60, hot)])
    y = np.concatenate([rng.uniform(EXTENT[1], EXTENT[3], n - hot), rng.normal(1500, 60, hot)])
    return np.clip(x, *EXTENT[0::2]).astype(np.float32), np.clip(y, *EXTENT[1::2]).astype(np.float32)


def make_section(seed=0, sizes=SIZES, dup_pairs=DUP_PAIRS) -> pa.Table:
    rng = np.random.default_rng(seed)
    genes, xs, ys = [], [], []
    for name, n in sizes.items():
        x, y = _points(rng, n)
        genes.append(np.full(n, name, dtype=object))
        xs.append(x)
        ys.append(y)
    if dup_pairs:
        x, y = _points(rng, dup_pairs)
        genes.append(np.full(2 * dup_pairs, "DUP", dtype=object))
        xs.append(np.repeat(x, 2))
        ys.append(np.repeat(y, 2))
    gene = np.concatenate(genes)
    x = np.concatenate(xs)
    y = np.concatenate(ys)
    perm = rng.permutation(gene.size)  # source rows in arbitrary order, as Xenium's are
    gene, x, y = gene[perm], x[perm], y[perm]
    n = gene.size
    ids = rng.choice(np.uint64(1) << np.uint64(40), size=n, replace=False).astype(np.uint64)
    cell = np.where(rng.random(n) < 0.2, "UNASSIGNED",
                    np.char.add("cell-", rng.integers(0, 5000, n).astype(str)))
    return pa.table({
        "feature_name": pa.array(gene.tolist()).dictionary_encode(),
        "x": x, "y": y,
        "transcript_id": ids,
        "qv": rng.uniform(10, 40, n).astype(np.float32),
        "cell_id": pa.array(cell.tolist(), pa.large_string()),
    })


BUILD_ARGS = dict(gene_col="feature_name", x_col="x", y_col="y", id_col="transcript_id",
                  columns=["qv", "cell_id"])


@pytest.fixture(scope="session")
def section() -> pa.Table:
    return make_section()


@pytest.fixture(scope="session")
def store_path(section, tmp_path_factory) -> str:
    out = str(tmp_path_factory.mktemp("hlod") / "points.zarr")
    build(section, out, log=lambda _: None, **BUILD_ARGS)
    return out
