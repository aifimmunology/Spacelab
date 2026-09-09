import json

from assistant_metadata import build_assistant_metadata, write_assistant_metadata


def _write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value))


def test_builds_bounded_dataset_contract(tmp_path):
    root = tmp_path / "sample-spatial-viz.zarr"
    (root / "0").mkdir(parents=True)
    _write_json(
        root / "0" / ".zattrs",
        {"omero": {"channels": [{"label": "DAPI", "active": True, "color": "FFFFFF"}]}},
    )
    _write_json(
        root / "cells" / ".zattrs",
        {
            "number_cells": 12,
            "spatial_units": "microns",
            "annotation_dropdown_options": ["None", "cell_type", "score"],
            "X_gene_names": ["CD3D", "MS4A1"],
            "assistant_expression_missing_cell_count": 3,
            "assistant_expression_missing_cell_fraction": 0.25,
            "assistant_expression_missing_cells_zero_filled": True,
        },
    )
    _write_json(root / "cells" / "obs" / "cell_type" / ".zattrs", {"categories": ["T", "B"]})
    _write_json(root / "cells" / "obs" / "score" / ".zattrs", {})
    _write_json(root / "transcripts" / ".zattrs", {"spatial_units": "microns"})
    _write_json(
        root / "transcripts" / "positions" / ".zattrs",
        {"gene_names": ["MS4A1", "CD3D"]},
    )

    result = build_assistant_metadata(
        root,
        "sample",
        {
            "majorLabel": "Tonsil",
            "filterableMetadata": {"species": "Human", "platform": "Xenium 1.0"},
        },
        expression_transform="normalized_log1p",
    )

    assert result["schemaVersion"] == 1
    assert result["dataset"]["label"] == "Tonsil"
    assert result["dataset"]["cellCount"] == 12
    assert result["capabilities"]["roi"] is False
    assert result["image"]["channels"][0]["label"] == "DAPI"
    assert result["cells"]["annotations"][0]["categories"]["names"] == ["B", "T"]
    assert result["cells"]["annotations"][1]["kind"] == "continuous"
    assert result["cells"]["expressionSemantics"]["rawCounts"] is False
    assert result["cells"]["expressionSemantics"] == {
        "transformation": "normalized_log1p",
        "rawCounts": False,
        "missingCellCount": 3,
        "missingCellFraction": 0.25,
        "missingCellsZeroFilled": True,
        "missingCellsMayBeZeroFilled": True,
    }
    assert result["dataset"]["metadata"] == {
        "species": "Human",
        "platform": "Xenium 1.0",
        "expressionMissingCellCount": 3,
        "expressionMissingCellFraction": 0.25,
        "expressionMissingCellsZeroFilled": True,
    }
    assert result["transcripts"]["genes"]["names"] == ["CD3D", "MS4A1"]


def test_writes_sidecar_atomically(tmp_path):
    root = tmp_path / "sample-spatial-viz.zarr"
    output = write_assistant_metadata(root, "sample")

    assert output.name == "assistant-metadata.json"
    assert json.loads(output.read_text())["dataset"]["id"] == "sample"
    assert not (root / ".assistant-metadata.json.tmp").exists()


def test_rejects_placeholder_expression_and_matches_annotation_overrides(tmp_path):
    root = tmp_path / "sample-spatial-viz.zarr"
    _write_json(
        root / "cells" / ".zattrs",
        {
            "assistant_expression_available": False,
            "assistant_expression_transform": "unknown",
            "X_gene_names": ["0"],
            "annotation_dropdown_options": ["leiden_clusters", "tls_index", "score"],
        },
    )
    for name in ("leiden_clusters", "tls_index", "score"):
        _write_json(root / "cells" / "obs" / name / ".zattrs", {})

    result = build_assistant_metadata(
        root,
        "sample",
        {
            "customColors": {
                "tls_index": {
                    "continuous": False,
                    "colors": {"0": [0, 0, 0], "1": [255, 255, 255]},
                },
                "score": {"continuous": True},
            }
        },
    )

    assert result["capabilities"]["cellExpression"] is False
    assert result["cells"]["expressionGenes"]["names"] == []
    annotations = {item["name"]: item for item in result["cells"]["annotations"]}
    assert annotations["leiden_clusters"]["kind"] == "categorical"
    assert annotations["tls_index"]["kind"] == "categorical"
    assert annotations["tls_index"]["categories"]["names"] == ["0", "1"]
    assert annotations["score"]["kind"] == "continuous"


def test_oversized_vocabularies_fit_the_browser_budget(tmp_path):
    root = tmp_path / "sample-spatial-viz.zarr"
    long_names = [f"GENE_{index:05d}_" + "X" * 240 for index in range(15_000)]
    _write_json(
        root / "cells" / ".zattrs",
        {
            "assistant_expression_available": True,
            "assistant_expression_transform": "normalized_log1p",
            "assistant_expression_missing_cell_count": 250,
            "assistant_expression_missing_cell_fraction": 0.025,
            "assistant_expression_missing_cells_zero_filled": True,
            "X_gene_names": long_names,
        },
    )
    _write_json(root / "transcripts" / "positions" / ".zattrs", {"gene_names": long_names})

    result = build_assistant_metadata(root, "sample")
    output = write_assistant_metadata(root, "sample")
    serialized = json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode()

    assert len(serialized) <= 1_900_000
    assert output.stat().st_size <= 1_900_000
    assert result["truncated"] is True
    assert result["cells"]["expressionGenes"]["count"] == 15_000
    assert len(result["cells"]["expressionGenes"]["names"]) < 10_000
    assert result["dataset"]["metadata"] == {
        "expressionMissingCellCount": 250,
        "expressionMissingCellFraction": 0.025,
        "expressionMissingCellsZeroFilled": True,
    }
