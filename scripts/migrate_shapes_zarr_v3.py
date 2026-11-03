"""Rewrite each store's shapes/<element>/shapes.zarr from the zarr v2 layout

    .zattrs (polygon_offset, number_cells, ...), uns/polygon_vertices, uns/polygon_offset

to the zarr v3 layout data/prep_spatialdata.py now writes:

    zarr.json (all of those attrs, polygon_offset included), polygon_vertices

from the sidecar already on disk (the inputs are not read). The vertices are rewritten
with the same writer prep uses, then compared with the old ones before the old sidecar
is replaced. Stores whose shapes.zarr is already v3 are skipped.

    .venv/bin/python migrate_shapes_zarr_v3.py [--out spatialdata]
"""

import argparse
import importlib.util
import json
import shutil
import warnings
from pathlib import Path

import numpy as np
import zarr

warnings.filterwarnings("ignore")
HERE = Path(__file__).parent


def load_prep():
    spec = importlib.util.spec_from_file_location(
        "prep_spatialdata", HERE / "Spacelab/data/prep_spatialdata.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def migrate(prep, sidecar: Path) -> str:
    if (sidecar / "zarr.json").exists():
        return "already v3"
    old = zarr.open_group(str(sidecar), mode="r")
    attrs = dict(old.attrs)
    vertices = np.asarray(old["uns/polygon_vertices"][...])
    assert int(old["uns/polygon_offset"][...]) == attrs["polygon_offset"]

    tmp = sidecar.with_name("shapes.zarr.tmp")
    prep.write_shapes_group(str(tmp), vertices, attrs)

    new = zarr.open_group(str(tmp), mode="r")
    assert new.metadata.zarr_format == 3
    assert sorted(new.keys()) == ["polygon_vertices"], list(new.keys())
    assert dict(new.attrs) == attrs
    assert np.array_equal(new["polygon_vertices"][...], vertices, equal_nan=True)
    assert json.loads((tmp / "zarr.json").read_text())["attributes"]["polygon_offset"] == attrs["polygon_offset"]

    shutil.rmtree(sidecar)
    tmp.rename(sidecar)
    return f"{vertices.size} floats, polygon_offset {attrs['polygon_offset']}"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(HERE / "spatialdata"))
    args = ap.parse_args()
    prep = load_prep()
    for sidecar in sorted(Path(args.out).glob("*.zarr/shapes/*/shapes.zarr")):
        print(sidecar.parts[-4], migrate(prep, sidecar), flush=True)


if __name__ == "__main__":
    main()
