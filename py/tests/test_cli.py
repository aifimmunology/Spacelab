import json
import shutil

import zarr

from spacelab.hlod.cli import main
from spacelab.hlod.hilbert import xy2d_scalar

from conftest import make_section


def test_build_verify_cli(tmp_path):
    src = tmp_path / "t.parquet"
    import pyarrow.parquet as pq

    pq.write_table(make_section(seed=9, sizes={"A": 4000, "B": 30_000}, dup_pairs=0), src)
    out = str(tmp_path / "points.zarr")
    assert main(["build", "--input", str(src), "--output", out, "--columns", "qv,cell_id",
                 "--P", "3000"]) == 0
    assert main(["verify", out, "--roi-samples", "10"]) == 0

    bad = str(tmp_path / "bad.zarr")
    shutil.copytree(out, bad)
    arr = zarr.open_group(bad, mode="r+")["index/cell_index"]
    ci = arr[:]
    ci[0, 3] += 1  # one cell boundary off by a row
    arr[:] = ci
    assert main(["verify", bad, "--roi-samples", "0"]) == 1


def test_fixtures_cli(tmp_path):
    out = tmp_path / "hilbert.json"
    assert main(["fixtures", "--out", str(out)]) == 0
    rows = json.loads(out.read_text())
    assert len(rows) == 1000 and any(r["order"] == 16 for r in rows)
    assert all(0 <= r["d"] < 4 ** r["order"] for r in rows)
    assert all(xy2d_scalar(r["order"], r["x"], r["y"]) == r["d"] for r in rows)
