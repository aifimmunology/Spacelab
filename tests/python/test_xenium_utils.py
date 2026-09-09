"""Tests for data/xenium_utils.py — the pure helpers shared by the prep pipeline.

Lifted from (and superseding the coverage of) prep_xenium_data.py's
run_self_tests(). The cell-ID vectors are the cross-language contract shared
with the app-side tests (src/utils/functions.test.ts).
"""

import json
from pathlib import Path

import pandas as pd
import pytest
from xenium_utils import (
    build_hierarchy_from_obs,
    decode_cell_id_to_int,
    encode_int_to_cell_id,
    format_cell_count,
    get_tissue_id_for_path,
    plan_expression_transform,
)

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"


class TestFormatCellCount:
    @pytest.mark.parametrize(
        ("n", "expected"),
        [
            (5, "5"),
            (999, "999"),
            (1000, "1k"),
            (1500, "1.5k"),
            (12345, "12.3k"),
            (999_949, "999.9k"),  # truncates to one decimal, does not round
            (1_000_000, "1M"),
            (2_500_000, "2.5M"),
        ],
    )
    def test_formatting(self, n, expected):
        assert format_cell_count(n) == expected


class TestExpressionTransformProvenance:
    def test_raw_source_is_the_only_case_that_authorizes_normalize_log1p(self):
        assert plan_expression_transform(
            {"assistant_expression_transform": "raw_counts"}
        ) == (True, "normalized_log1p")

    @pytest.mark.parametrize("declared", ["normalized_log1p", "sqrt_normalized", "unknown"])
    def test_explicit_non_raw_source_is_preserved(self, declared):
        assert plan_expression_transform(
            {"assistant_expression_transform": declared}
        ) == (False, declared)

    def test_missing_source_metadata_remains_unknown(self):
        assert plan_expression_transform({}) == (False, "unknown")

    def test_legacy_explicit_source_metadata_is_preserved(self):
        assert plan_expression_transform(
            {"expression_transform": "library_size_scaled"}
        ) == (False, "library_size_scaled")


class TestCellIdCoding:
    def test_documented_10x_pair(self):
        assert decode_cell_id_to_int("ffkpbaba-1") == 1437536272
        assert encode_int_to_cell_id(1437536272, "1") == "ffkpbaba-1"

    def test_cross_language_contract_vectors(self):
        vectors = json.loads((FIXTURES / "cell_id_vectors.json").read_text())["vectors"]
        assert len(vectors) >= 20
        for v in vectors:
            assert encode_int_to_cell_id(v["int"], str(v["suffix"])) == v["cellId"]
            assert decode_cell_id_to_int(v["cellId"]) == v["int"]

    def test_round_trip(self):
        for n in (0, 1, 255, 65535, 2**32 - 1):
            assert decode_cell_id_to_int(encode_int_to_cell_id(n)) == n


class TestGetTissueIdForPath:
    tis_ids = ["TIS10737-001-001", "TIS200-002"]
    cc_paths = [
        "/path/to/xenium_TIS10737-001-001_adata_scvi_cellcharter.h5ad",
        "/path/to/xenium_TIS200-002_adata_scvi_cellcharter.h5ad",
    ]
    cl_paths = ["/path/to/adata_labels.csv"]
    gp_paths = [
        "/path/to/TIS10737-001-001_gene_panel.json",
        "/path/to/TIS200-002_gene_panel.json",
    ]

    def test_substring_matching(self):
        assert (
            get_tissue_id_for_path(
                self.cc_paths[0], self.tis_ids, self.cc_paths, self.cl_paths, self.gp_paths
            )
            == "TIS10737-001-001"
        )
        assert (
            get_tissue_id_for_path(
                self.gp_paths[1], self.tis_ids, self.cc_paths, self.cl_paths, self.gp_paths
            )
            == "TIS200-002"
        )

    def test_index_based_fallback(self):
        assert (
            get_tissue_id_for_path(
                self.cl_paths[0], self.tis_ids, self.cc_paths, self.cl_paths, self.gp_paths
            )
            == "TIS10737-001-001"
        )

    def test_single_tissue_fallback(self):
        assert get_tissue_id_for_path("/some/random/file.csv", ["TIS_ONLY"], [], [], []) == "TIS_ONLY"

    def test_unmappable_raises(self):
        with pytest.raises(ValueError):
            get_tissue_id_for_path("/nope.csv", self.tis_ids, [], [], [])

    def test_empty_tissue_ids_raises(self):
        with pytest.raises(ValueError):
            get_tissue_id_for_path("/x.csv", [], [], [], [])


class TestBuildHierarchy:
    def test_two_level_hierarchy(self):
        obs = pd.DataFrame(
            {
                "level1": ["T-cell", "T-cell", "B-cell", "B-cell"],
                "level2": ["CD4+ T", "CD8+ T", "Naive B", "Memory B"],
            },
            index=["cell1", "cell2", "cell3", "cell4"],
        )
        assert build_hierarchy_from_obs(obs, ["level1", "level2"]) == {
            "T-cell": {"level2": ["CD4+ T", "CD8+ T"]},
            "B-cell": {"level2": ["Naive B", "Memory B"]},
        }

    def test_collision_detection(self):
        obs = pd.DataFrame(
            {
                "level1": ["T-cell", "T-cell", "B-cell", "B-cell"],
                # CD4+ T under both T-cell and B-cell
                "level2": ["CD4+ T", "CD8+ T", "CD4+ T", "Memory B"],
            }
        )
        with pytest.raises(ValueError, match="Collision"):
            build_hierarchy_from_obs(obs, ["level1", "level2"])

    def test_missing_column_raises(self):
        obs = pd.DataFrame({"level1": ["a"]})
        with pytest.raises(ValueError, match="missing"):
            build_hierarchy_from_obs(obs, ["level1", "level2"])

    def test_nan_children_dropped(self):
        obs = pd.DataFrame(
            {
                "level1": ["T-cell", "T-cell"],
                "level2": ["CD4+ T", None],
            }
        )
        assert build_hierarchy_from_obs(obs, ["level1", "level2"]) == {
            "T-cell": {"level2": ["CD4+ T"]}
        }
