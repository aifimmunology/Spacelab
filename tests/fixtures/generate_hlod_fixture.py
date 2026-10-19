"""Writes tests/fixtures/hlod/: Hilbert test vectors and two small Hilbert LOD
stores (shard index at the end and at the start, small chunks and shards so
reads cross shard boundaries) for the TypeScript tests in src/hlod.

    uv run --project py --extra hlod python tests/fixtures/generate_hlod_fixture.py
"""

import json
import os
import shutil
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "py", "tests"))

from conftest import make_section  # noqa: E402

from spacelab.hlod.build import build  # noqa: E402
from spacelab.hlod.cli import fixtures  # noqa: E402
from spacelab.hlod.read import Store  # noqa: E402

OUT = os.path.join(HERE, "hlod")


def main():
    shutil.rmtree(OUT, ignore_errors=True)
    os.makedirs(OUT)
    with open(os.path.join(OUT, "hilbert.json"), "w") as f:
        json.dump(fixtures(), f, separators=(",", ":"))
    table = make_section(seed=21, sizes={"A": 300, "B": 6000, "C": 40_000}, dup_pairs=0)
    expected = {}
    for loc in ("end", "start"):
        path = os.path.join(OUT, f"small-{loc}.zarr")
        build(table, path, gene_col="feature_name", x_col="x", y_col="y",
              id_col="transcript_id", P=1500, chunk=1024, shard=8192, index_location=loc,
              original_index=False, log=lambda _: None)
        s = Store(path)
        # Checksums of each gene's rows so the TS tests can compare without parsing zarr.
        expected = {
            "genes": s.genes, "Dmax": s.Dmax, "gene_offsets": s.gene_offsets.tolist(),
            "level_offsets": s.level_offsets.tolist(),
            "cell_index": s.root["index/cell_index"][:].tolist(),
            "coord_sums": [float(np.float64(s.gene(i).coords()).sum()) for i in range(len(s.genes))],
            "first_rows": s.root["coords"][:4].tolist(),
        }
    with open(os.path.join(OUT, "expected.json"), "w") as f:
        json.dump(expected, f)
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
