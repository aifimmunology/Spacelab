"""Build bounded, versioned metadata for the spatial assistant.

The browser renders the Zarr stores directly, but the assistant should reason
over a compact description of a dataset rather than raw cells, polygons, or
transcript coordinates. This module derives that description only from small
JSON attributes and the tissue-set manifest.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
from pathlib import Path
from typing import Any


SCHEMA_VERSION = 1
SIDECAR_NAME = "assistant-metadata.json"
MAX_SIDECAR_BYTES = 1_900_000
MAX_VOCABULARY_NAMES = 10_000
MAX_ANNOTATIONS = 128
MAX_CHANNELS = 256
MAX_AUXILIARY_ITEMS = 50
EXPRESSION_ALIGNMENT_METADATA_KEYS = (
    "expressionMissingCellCount",
    "expressionMissingCellFraction",
    "expressionMissingCellsZeroFilled",
)


def _read_json(path: Path) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text())
    except (OSError, json.JSONDecodeError):
        return {}
    return value if isinstance(value, dict) else {}


def _strings(value: object) -> list[str]:
    if not isinstance(value, list):
        return []
    return [item[:256] for item in value if isinstance(item, str) and item]


def _vocabulary(names: list[str]) -> dict[str, Any]:
    canonical = sorted(set(names))
    digest = hashlib.sha256("\n".join(canonical).encode()).hexdigest()
    return {
        "count": len(canonical),
        "sha256": digest,
        "names": canonical[:MAX_VOCABULARY_NAMES],
    }


def _text(value: object, default: str = "", limit: int = 2_000) -> str:
    return value[:limit] if isinstance(value, str) else default


def _nonnegative_int(value: object) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def _unit_fraction(value: object) -> float | None:
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        return None
    number = float(value)
    return number if math.isfinite(number) and 0 <= number <= 1 else None


def _bounded_json(value: object, depth: int = 0) -> Any:
    if value is None or isinstance(value, (bool, int)):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, str):
        return value[:1_000]
    if depth >= 3:
        return None
    if isinstance(value, list):
        return [_bounded_json(item, depth + 1) for item in value[:20]]
    if isinstance(value, dict):
        return {
            str(key)[:128]: _bounded_json(item, depth + 1) for key, item in list(value.items())[:20]
        }
    return str(value)[:1_000]


def _bounded_items(value: object) -> list[Any]:
    if not isinstance(value, list):
        return []
    result = []
    for item in value[:MAX_AUXILIARY_ITEMS]:
        bounded = _bounded_json(item)
        if len(json.dumps(bounded).encode()) <= 4_096:
            result.append(bounded)
    return result


def _safe_manifest_metadata(value: object) -> dict[str, str | list[str]]:
    if not isinstance(value, dict):
        return {}
    result: dict[str, str | list[str]] = {}
    for key, item in list(value.items())[:100]:
        if not isinstance(key, str):
            continue
        if isinstance(item, (str, int, float, bool)):
            result[key[:128]] = str(item)[:512]
        elif isinstance(item, list) and all(
            isinstance(entry, (str, int, float, bool)) for entry in item
        ):
            result[key[:128]] = [str(entry)[:512] for entry in item[:20]]
    return result


def _channels(zarr_dir: Path, manifest_entry: dict[str, Any]) -> list[dict[str, Any]]:
    raw = manifest_entry.get("channels")
    if not isinstance(raw, list):
        raw = _read_json(zarr_dir / "0" / ".zattrs").get("omero", {}).get("channels", [])
    if not isinstance(raw, list):
        return []

    result = []
    for index, channel in enumerate(raw[:MAX_CHANNELS]):
        if not isinstance(channel, dict):
            continue
        label = channel.get("label", channel.get("channel_name", f"Channel {index + 1}"))
        if not isinstance(label, str):
            continue
        bounded = {
            "index": index,
            "label": label[:256],
            "active": bool(channel.get("active", False)),
        }
        if isinstance(channel.get("color"), str):
            bounded["color"] = channel["color"][:32]
        if isinstance(channel.get("window"), dict):
            window = channel["window"]
            if all(
                isinstance(window.get(key), (int, float)) for key in ("min", "max", "start", "end")
            ):
                bounded["window"] = {key: window[key] for key in ("min", "max", "start", "end")}
        result.append(bounded)
    return result


def build_assistant_metadata(
    zarr_dir: str | Path,
    dataset_id: str,
    manifest_entry: dict[str, Any] | None = None,
    *,
    expression_transform: str | None = None,
) -> dict[str, Any]:
    root = Path(zarr_dir)
    entry = manifest_entry or {}
    cells_attrs = _read_json(root / "cells" / ".zattrs")
    transcripts_attrs = _read_json(root / "transcripts" / ".zattrs")
    transcript_position_attrs = _read_json(root / "transcripts" / "positions" / ".zattrs")

    expression_genes = _strings(cells_attrs.get("X_gene_names"))
    declared_expression = cells_attrs.get("assistant_expression_available")
    placeholder_expression = len(expression_genes) == 1 and expression_genes[0] in {"0", ""}
    expression_available = (
        declared_expression
        if isinstance(declared_expression, bool)
        else bool(expression_genes) and not placeholder_expression
    )
    if not expression_available:
        expression_genes = []
    declared_transform = cells_attrs.get("assistant_expression_transform")
    resolved_transform = expression_transform or (
        declared_transform if isinstance(declared_transform, str) else "unknown"
    )
    transcript_genes = _strings(transcript_position_attrs.get("gene_names"))
    annotation_names = _strings(cells_attrs.get("annotation_dropdown_options"))
    annotation_names = [name for name in annotation_names if name != "None"]

    annotations = []
    custom_colors = entry.get("customColors") if isinstance(entry.get("customColors"), dict) else {}
    for name in annotation_names[:MAX_ANNOTATIONS]:
        attrs = _read_json(root / "cells" / "obs" / name / ".zattrs")
        categories = _strings(attrs.get("categories"))
        custom = custom_colors.get(name) if isinstance(custom_colors, dict) else None
        custom = custom if isinstance(custom, dict) else {}
        force_categorical = custom.get("continuous") is False
        force_continuous = custom.get("continuous") is True
        is_categorical = bool(categories) or bool(re.search("cluster", name, re.IGNORECASE))
        if force_categorical and not categories and isinstance(custom.get("colors"), dict):
            categories = _strings(list(custom["colors"].keys()))
        kind = (
            "continuous"
            if force_continuous
            else "categorical"
            if force_categorical or is_categorical
            else "continuous"
        )
        annotations.append(
            {
                "name": name,
                "kind": kind,
                **(
                    {"categories": _vocabulary(categories)}
                    if kind == "categorical" and categories
                    else {}
                ),
            }
        )

    filterable = _safe_manifest_metadata(entry.get("filterableMetadata"))
    spatial_units = cells_attrs.get("spatial_units") or transcripts_attrs.get("spatial_units")
    is_raw_counts = resolved_transform == "raw_counts"
    image_channels = _channels(root, entry)
    missing_cell_count = _nonnegative_int(
        cells_attrs.get("assistant_expression_missing_cell_count")
    )
    missing_cell_fraction = _unit_fraction(
        cells_attrs.get("assistant_expression_missing_cell_fraction")
    )
    missing_cells_zero_filled = (
        cells_attrs.get("assistant_expression_missing_cells_zero_filled") is True
    )
    dataset_metadata: dict[str, Any] = dict(filterable)
    if missing_cell_count is not None:
        dataset_metadata["expressionMissingCellCount"] = missing_cell_count
    if missing_cell_fraction is not None:
        dataset_metadata["expressionMissingCellFraction"] = missing_cell_fraction
    if missing_cell_count is not None or missing_cell_fraction is not None:
        dataset_metadata["expressionMissingCellsZeroFilled"] = missing_cells_zero_filled

    payload = {
        "schemaVersion": SCHEMA_VERSION,
        "dataset": {
            "id": dataset_id,
            "label": _text(entry.get("majorLabel"), dataset_id, 1_000),
            "description": _text(entry.get("description")),
            "species": filterable.get("species", "Unknown"),
            "tissue": filterable.get("tissueType", "Unknown"),
            "assay": filterable.get("platform", "Unknown"),
            "cellCount": cells_attrs.get("number_cells"),
            "spatialUnits": spatial_units if isinstance(spatial_units, str) else "unknown",
            # Chat context already carries this bounded metadata object. Keeping
            # alignment facts here makes them available to the backend without
            # expanding the top-level wire schema.
            "metadata": dataset_metadata,
        },
        "capabilities": {
            "image": (root / "0").is_dir(),
            "cells": (root / "cells").is_dir(),
            "transcripts": (root / "transcripts").is_dir(),
            "cellExpression": expression_available,
            "roi": False,
            "differentialExpression": False,
            "spatialNeighborhoods": False,
        },
        "image": {"channels": image_channels},
        "cells": {
            "annotations": annotations,
            "expressionGenes": _vocabulary(expression_genes),
            "expressionSemantics": {
                "transformation": resolved_transform,
                "rawCounts": is_raw_counts,
                "missingCellCount": missing_cell_count,
                "missingCellFraction": missing_cell_fraction,
                "missingCellsZeroFilled": missing_cells_zero_filled,
                # Retained for old sidecar consumers, but now derived from the
                # recorded alignment rather than guessed from the transform.
                "missingCellsMayBeZeroFilled": missing_cells_zero_filled,
            },
        },
        "transcripts": {
            "genes": _vocabulary(transcript_genes),
            "displaySemantics": {
                "qualityFiltered": True,
                "mayBeReservoirDownsampled": True,
                "defaultMaximumPointsPerGene": 800_000,
            },
        },
        "summarySemantics": {"categoryScope": "whole_dataset", "viewportAggregates": False},
        "ontologyMappings": _bounded_items(entry.get("assistantOntologyMappings")),
        "citations": _bounded_items(entry.get("assistantCitations")),
    }
    return _fit_payload(payload)


def _fit_payload(payload: dict[str, Any]) -> dict[str, Any]:
    """Keep optional inline vocabularies within the browser's sidecar budget."""

    def size() -> int:
        return len(_serialize_payload(payload).encode())

    if size() <= MAX_SIDECAR_BYTES:
        return payload
    payload["truncated"] = True
    payload["ontologyMappings"] = []
    payload["citations"] = []

    vocabularies = [payload["cells"]["expressionGenes"], payload["transcripts"]["genes"]]
    vocabularies.extend(
        annotation["categories"]
        for annotation in payload["cells"]["annotations"]
        if "categories" in annotation
    )
    while size() > MAX_SIDECAR_BYTES:
        largest = max(vocabularies, key=lambda item: len(item["names"]), default=None)
        if not largest or not largest["names"]:
            break
        largest["names"] = largest["names"][: len(largest["names"]) // 2]

    if size() > MAX_SIDECAR_BYTES:
        metadata = payload["dataset"]["metadata"]
        payload["dataset"]["metadata"] = {
            key: metadata[key] for key in EXPRESSION_ALIGNMENT_METADATA_KEYS if key in metadata
        }
        payload["dataset"]["description"] = _text(payload["dataset"]["description"], limit=256)
    if size() > MAX_SIDECAR_BYTES:
        raise ValueError("assistant metadata cannot fit within the sidecar size limit")
    return payload


def _serialize_payload(payload: dict[str, Any]) -> str:
    """Serialize exactly as written so the budget and browser check cannot drift."""
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"


def write_assistant_metadata(
    zarr_dir: str | Path,
    dataset_id: str,
    manifest_entry: dict[str, Any] | None = None,
    *,
    expression_transform: str | None = None,
) -> Path:
    root = Path(zarr_dir)
    root.mkdir(parents=True, exist_ok=True)
    output = root / SIDECAR_NAME
    temporary = root / f".{SIDECAR_NAME}.tmp"
    payload = build_assistant_metadata(
        root,
        dataset_id,
        manifest_entry,
        expression_transform=expression_transform,
    )
    temporary.write_text(_serialize_payload(payload))
    os.replace(temporary, output)
    return output


def write_manifest_sidecars(
    output_dir: str | Path,
    manifest: dict[str, Any],
    *,
    expression_transform: str | None = None,
) -> list[Path]:
    root = Path(output_dir)
    outputs = []
    for dataset_id, entry in manifest.items():
        if not isinstance(dataset_id, str) or not isinstance(entry, dict):
            continue
        zarr_dir = root / f"{dataset_id}-spatial-viz.zarr"
        if zarr_dir.is_dir():
            outputs.append(
                write_assistant_metadata(
                    zarr_dir,
                    dataset_id,
                    entry,
                    expression_transform=expression_transform,
                )
            )
    return outputs


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("data_dir", help="Directory containing tissue-set-manifest.json")
    parser.add_argument(
        "--expression-transform",
        default=None,
        choices=("normalized_log1p", "raw_counts", "unknown", "not_applicable"),
    )
    args = parser.parse_args()
    data_dir = Path(args.data_dir)
    manifest = _read_json(data_dir / "tissue-set-manifest.json")
    if not manifest:
        parser.error(f"No readable tissue-set-manifest.json in {data_dir}")
    outputs = write_manifest_sidecars(
        data_dir,
        manifest,
        expression_transform=args.expression_transform,
    )
    print(f"Wrote {len(outputs)} assistant metadata sidecar(s) in {data_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
