"""Pure helper functions shared by the Xenium data-prep pipeline.

Kept free of heavy scientific imports (dask, scanpy, tifffile, ...) so they can
be imported and unit-tested cheaply (see tests/python/). The cell-ID encoding
must stay in lockstep with the app-side implementation in
src/utils/functions.ts (encodeCellIdToStr); the shared contract vectors live in
tests/fixtures/cell_id_vectors.json.
"""

import os

import pandas as pd


def plan_expression_transform(source_metadata: dict) -> tuple[bool, str]:
    """Return whether to normalize/log1p and the transform provenance to persist.

    Numeric values cannot establish preprocessing provenance. Only an explicit
    source declaration of ``raw_counts`` authorizes this pipeline to transform
    the matrix; other declarations are preserved and missing metadata stays
    ``unknown``.
    """
    declared = source_metadata.get("assistant_expression_transform")
    if not isinstance(declared, str) or not declared.strip():
        declared = source_metadata.get("expression_transform")
    if not isinstance(declared, str) or not declared.strip():
        return False, "unknown"
    declared = declared.strip()
    if declared == "raw_counts":
        return True, "normalized_log1p"
    return False, declared


def format_cell_count(n: int) -> str:
    """Formats cell counts to a clean string, e.g., 103, 1k, 999.9k, 2.3M."""
    if n < 1000:
        return str(n)
    elif n < 1_000_000:
        val = int(n / 100) / 10.0
        return f"{val:g}k"
    else:
        val = int(n / 100000) / 10.0
        return f"{val:g}M"


def decode_cell_id_to_int(cell_id_str: str) -> int:
    """Decode a Xenium cell id ('ffkpbaba-1') back to its integer prefix.

    See https://www.10xgenomics.com/support/software/xenium-onboard-analysis/latest/advanced/xoa-output-zarr#cellID
    """
    shifted_str = str(cell_id_str).split('-')[0]
    shifted_to_hex = {
        'a': '0', 'b': '1', 'c': '2', 'd': '3',
        'e': '4', 'f': '5', 'g': '6', 'h': '7',
        'i': '8', 'j': '9', 'k': 'a', 'l': 'b',
        'm': 'c', 'n': 'd', 'o': 'e', 'p': 'f'
    }
    hex_str = ''.join(shifted_to_hex.get(c, c) for c in shifted_str)
    try:
        return int(hex_str, 16)
    except ValueError:
        return cell_id_str


def encode_int_to_cell_id(cell_id_int: int, suffix: str = "-1") -> str:
    """Encode an integer cell-id prefix to the Xenium string form."""
    try:
        hex_str = hex(cell_id_int)[2:]
    except TypeError:
        return str(cell_id_int)

    hex_str = hex_str.zfill(8)
    hex_to_shifted = {
        '0': 'a', '1': 'b', '2': 'c', '3': 'd',
        '4': 'e', '5': 'f', '6': 'g', '7': 'h',
        '8': 'i', '9': 'j', 'a': 'k', 'b': 'l',
        'c': 'm', 'd': 'n', 'e': 'o', 'f': 'p'
    }
    shifted_str = ''.join(hex_to_shifted.get(c, c) for c in hex_str)
    return f"{shifted_str}-{suffix}"


def build_hierarchy_from_obs(obs: "pd.DataFrame", level_cols: list[str]) -> dict:
    """Build the cell-type hierarchy {parent: {level: [labels]}} from an obs table.

    Raises ValueError when a child label appears under multiple parents
    (a collision would make the hierarchy ambiguous in the app).
    """
    if not all(col in obs.columns for col in level_cols):
        raise ValueError("Some level columns are missing in obs")

    hierarchy = {}
    level1_labels = obs[level_cols[0]].unique()

    for parent in level1_labels:
        hierarchy[parent] = {}
        idx = obs[level_cols[0]] == parent
        sub_obs = obs[idx]

        for level in level_cols[1:]:
            labels = sub_obs[level].unique()
            labels = [lbl for lbl in labels if lbl is not None and not pd.isna(lbl)]

            for lbl in labels:
                for other_parent in hierarchy:
                    if other_parent == parent:
                        continue
                    if level in hierarchy[other_parent] and lbl in hierarchy[other_parent][level]:
                        raise ValueError(f"Collision: '{lbl}' in {level} appears under multiple parents")

            hierarchy[parent][level] = list(labels)

    return hierarchy


def get_tissue_id_for_path(
    path: str,
    tissue_ids: list[str],
    cellcharter_paths: list[str],
    cell_labels_paths: list[str],
    gene_panel_paths: list[str]
) -> str:
    """
    Robustly maps a file path to its corresponding tissue ID.
    First, it checks if any tissue ID is a substring of the path.
    If not, it checks which list (cellcharter, cell_labels, or gene_panel) the path belongs to,
    and maps it by index to tissue_ids.
    If all else fails, it defaults to the first tissue ID if there's only one, or raises/logs an error.
    """
    if not tissue_ids:
        raise ValueError("tissue_ids list is empty")

    filename = os.path.basename(path)

    # 1. Try substring matching (case-insensitive or exact)
    for tis in tissue_ids:
        if tis.lower() in path.lower() or tis.lower() in filename.lower():
            return tis

    # 2. Try index-based matching within the corresponding list
    if cellcharter_paths and path in cellcharter_paths:
        try:
            idx = cellcharter_paths.index(path)
            if idx < len(tissue_ids):
                return tissue_ids[idx]
        except ValueError:
            pass
    if cell_labels_paths and path in cell_labels_paths:
        try:
            idx = cell_labels_paths.index(path)
            if idx < len(tissue_ids):
                return tissue_ids[idx]
        except ValueError:
            pass
    if gene_panel_paths and path in gene_panel_paths:
        try:
            idx = gene_panel_paths.index(path)
            if idx < len(tissue_ids):
                return tissue_ids[idx]
        except ValueError:
            pass

    # 3. Fallback: if only 1 tissue ID, default to it
    if len(tissue_ids) == 1:
        return tissue_ids[0]

    raise ValueError(f"Could not map path '{path}' to any tissue ID in {tissue_ids}")
