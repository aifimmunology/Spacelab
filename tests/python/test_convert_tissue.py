"""Tests for batch_pipeline/convert_tissue.py: config parsing and the display
windows that have to survive prep's contrast recompute."""

import json

import pytest

import convert_tissue as ct


def write_config(tmp_path, payload):
    path = tmp_path / "config.json"
    path.write_text(json.dumps(payload))
    return str(path)


class TestRoundArgs:
    def test_builds_a_merge_round_spec(self):
        spec, invert = ct.round_args(
            {"name": "T2", "tif": "/t/T2.ome.tif",
             "matrices": ["/m/upper.csv", "/m/lower.csv"]})
        assert spec == "T2=/t/T2.ome.tif=/m/upper.csv,/m/lower.csv"
        assert invert is False

    def test_accepts_a_single_matrix_key_and_the_invert_flag(self):
        spec, invert = ct.round_args(
            {"name": "HE", "tif": "/t/he.ome.tif", "matrix": "/m/he.csv",
             "invert": True})
        assert spec == "HE=/t/he.ome.tif=/m/he.csv"
        assert invert is True

    def test_a_round_with_no_matrix_is_already_aligned(self):
        """No matrix means the round is already on the morphology pixel grid;
        the merge resamples it through the identity rather than refusing it."""
        spec, invert = ct.round_args({"name": "T1", "tif": "/t/T1.ome.tif"})
        assert spec == "T1=/t/T1.ome.tif"
        assert invert is False


class TestLoadConfig:
    def test_reads_the_tissue_list(self, tmp_path):
        jobs = ct.load_config(write_config(tmp_path, {"tissues": [
            {"tissue_id": "a", "xenium_dir": "/data/a"},
            {"tissue_id": "b", "xenium_dir": "/data/b"},
        ]}))
        assert [j["tissue_id"] for j in jobs] == ["a", "b"]

    def test_accepts_a_bare_list_of_tissues(self, tmp_path):
        jobs = ct.load_config(write_config(
            tmp_path, [{"tissue_id": "a", "xenium_dir": "/data/a"}]))
        assert len(jobs) == 1

    def test_shared_defaults_are_inherited_by_every_tissue(self, tmp_path):
        jobs = ct.load_config(write_config(tmp_path, {
            "anndata": "cohort.h5ad",
            "cell_levels": ["l1", "l2"],
            "description": "shared",
            "tissues": [{"tissue_id": "a", "xenium_dir": "/data/a"},
                        {"tissue_id": "b", "xenium_dir": "/data/b"}],
        }))
        for job in jobs:
            assert job["anndata"] == "cohort.h5ad"
            assert job["cell_levels"] == ["l1", "l2"]
            assert job["description"] == "shared"

    def test_a_tissue_overrides_a_shared_default(self, tmp_path):
        jobs = ct.load_config(write_config(tmp_path, {
            "anndata": "cohort.h5ad",
            "tissues": [{"tissue_id": "a", "xenium_dir": "/data/a"},
                        {"tissue_id": "b", "xenium_dir": "/data/b",
                         "anndata": "just_b.h5ad"}],
        }))
        assert jobs[0]["anndata"] == "cohort.h5ad"
        assert jobs[1]["anndata"] == "just_b.h5ad"

    def test_rejects_a_tissue_missing_required_keys(self, tmp_path):
        with pytest.raises(SystemExit):
            ct.load_config(write_config(tmp_path, [{"tissue_id": "a"}]))

    def test_rejects_an_empty_config(self, tmp_path):
        with pytest.raises(SystemExit):
            ct.load_config(write_config(tmp_path, {"tissues": []}))

    def test_rejects_a_misspelled_top_level_key(self, tmp_path):
        """A typo in a shared default would otherwise be silently ignored and
        every tissue would convert without it."""
        with pytest.raises(SystemExit) as e:
            ct.load_config(write_config(tmp_path, {
                "anndatas": "cohort.h5ad",
                "tissues": [{"tissue_id": "a", "xenium_dir": "/data/a"}],
            }))
        assert "anndatas" in str(e.value)

    def test_rejects_duplicate_tissue_ids(self, tmp_path):
        """Two tissues with one id would race on the same state entry and the
        second would supersede the first's zarr."""
        with pytest.raises(SystemExit) as e:
            ct.load_config(write_config(tmp_path, [
                {"tissue_id": "a", "xenium_dir": "/data/a"},
                {"tissue_id": "a", "xenium_dir": "/data/other"},
            ]))
        assert "duplicate" in str(e.value)


class TestPinnedWindows:
    PAYLOAD = {"omero": {"channels": [
        {"label": "DAPI", "window": {"start": 0, "end": 10}},
        {"label": "HE_R", "window": {"start": 0, "end": 255},
         "preserveWindow": True},
        {"label": "HE_G", "window": {"start": 0, "end": 255},
         "preserveWindow": True},
    ]}}

    def write(self, tmp_path, payload):
        path = tmp_path / ".zattrs"
        path.write_text(json.dumps(payload))
        return str(path)

    def test_finds_only_the_flagged_channels(self, tmp_path):
        pinned = ct.pinned_windows(self.write(tmp_path, self.PAYLOAD))
        assert set(pinned) == {1, 2}
        assert pinned[1] == {"start": 0, "end": 255}

    def test_restores_flagged_windows_and_keeps_recomputed_ones(self, tmp_path):
        path = self.write(tmp_path, self.PAYLOAD)
        pinned = ct.pinned_windows(path)
        # stand in for prep's finalize_zarr_metadata_and_thumbnail(), which
        # rewrites every channel's window from per-channel percentiles
        clobbered = json.loads(json.dumps(self.PAYLOAD))
        clobbered["omero"]["channels"][0]["window"] = {"start": 3, "end": 9}
        clobbered["omero"]["channels"][1]["window"] = {"start": 158, "end": 240}
        clobbered["omero"]["channels"][2]["window"] = {"start": 114, "end": 229}
        path = self.write(tmp_path, clobbered)

        ct.restore_windows(path, pinned)
        after = json.loads(open(path).read())["omero"]["channels"]
        # the RGB bands go back to one shared window so white stays white
        assert after[1]["window"] == {"start": 0, "end": 255}
        assert after[2]["window"] == {"start": 0, "end": 255}
        # an ordinary fluorescence channel keeps its recomputed contrast
        assert after[0]["window"] == {"start": 3, "end": 9}

    def test_no_flagged_channels_leaves_the_file_untouched(self, tmp_path):
        payload = {"omero": {"channels": [{"label": "DAPI",
                                           "window": {"start": 0, "end": 10}}]}}
        path = self.write(tmp_path, payload)
        before = open(path).read()
        ct.restore_windows(path, ct.pinned_windows(path))
        assert open(path).read() == before
