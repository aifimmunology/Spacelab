#!/usr/bin/env python3

import argparse
import ast
import glob
import json
import logging
import os
import re
import shutil
import subprocess
import uuid as uuid_lib
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed

import dask
import dask.array as da
import imagecodecs
import numcodecs
import numpy as np
import pandas as pd
import requests
import scanpy as sc
import scipy.sparse
import tifffile
import zarr
from ome_types import from_xml
from PIL import Image

from xenium_utils import (
    build_hierarchy_from_obs,
    decode_cell_id_to_int,
    encode_int_to_cell_id,
    format_cell_count,
    get_tissue_id_for_path,
)

# Configure robust logging
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S"
)
logger = logging.getLogger(__name__)

XENIUM_OUTPUT_MARKERS = ('morphology_focus', 'cells.zarr.zip', 'gene_panel.json',
                         'transcripts.parquet', 'experiment.xenium')

# Fixes compatibility between NumPy 2.0+ and older zarr/anndata versions
if not hasattr(np, 'product'):
    np.product = np.prod


def normalize_filterable_metadata_value(values: list):
    """
    Collapse the per-file value list (from a groupby().to_dict(orient='list'))
    for one descriptor column into a single string, or a list of strings when
    multiple distinct values exist.
    """
    expanded = []
    for val in values:
        if isinstance(val, (list, tuple)):
            expanded.extend(str(x) for x in val)
            continue
        if isinstance(val, str):
            s = val.strip()
            if s.startswith('[') and s.endswith(']'):
                try:
                    parsed = ast.literal_eval(s)
                    if isinstance(parsed, (list, tuple)):
                        expanded.extend(str(x) for x in parsed)
                        continue
                except (ValueError, SyntaxError):
                    pass
            expanded.append(val)
        else:
            expanded.append(str(val))

    deduped = []
    for x in expanded:
        if x not in deduped:
            deduped.append(x)

    if not deduped:
        return ""
    if len(deduped) == 1:
        return deduped[0]
    return deduped


def download_interaction_data(target_dir: str):
    logger.info("Downloading interaction_input.csv from CellPhoneDB...")
    url = "https://raw.githubusercontent.com/ventolab/cellphonedb-data/master/data/interaction_input.csv"
    dest = os.path.join(target_dir, "interaction_input.csv")
    
    if os.path.exists(dest):
        logger.info("interaction_input.csv already exists. Skipping download.")
        return

    try:
        response = requests.get(url, timeout=10)
        response.raise_for_status()
        with open(dest, "wb") as f:
            f.write(response.content)
        logger.info("Successfully downloaded interaction_input.csv")
    except requests.exceptions.RequestException as e:
        logger.error(f"Failed to download interaction data: {e}")


def match_cell_labs_based_on_id(id_to_lab_hash: dict, lab_key: str, zarr_ids: np.ndarray, indices_to_drop: list=[]) -> tuple[list[str], list[str]]:
    output_labels = []
    # set mirror for O(1) membership: the list-based `i not in indices_to_drop`
    # is quadratic in dropped cells (hours-to-days when a run has 100k+ cells
    # absent from the labels), but callers rely on receiving/keeping a list
    drop_set = set(indices_to_drop)
    for i, num in enumerate(zarr_ids):
        zarr_num = num[0]
        dataset = num[1]
        zarr_str = encode_int_to_cell_id(zarr_num, dataset)
        label = id_to_lab_hash.get(zarr_str)
        if label is not None:
            output_labels.append(label)
        else:
            if i not in drop_set:
                drop_set.add(i)
                indices_to_drop.append(i)
    return output_labels, indices_to_drop
    

def build_celltype_hierarchy(data_obj: sc.AnnData, level_cols: list[str]) -> dict:
    """Build the cell-type hierarchy from adata.obs (see xenium_utils.build_hierarchy_from_obs)."""
    return build_hierarchy_from_obs(data_obj.obs, level_cols)


def run_self_tests():
    logger.info("=== Running prep_xenium_data.py Self-Tests ===")
    
    # 1. Test format_cell_count
    logger.info("Testing format_cell_count...")
    assert format_cell_count(5) == "5"
    assert format_cell_count(999) == "999"
    assert format_cell_count(1000) == "1k"
    assert format_cell_count(1500) == "1.5k"
    assert format_cell_count(12345) == "12.3k"
    assert format_cell_count(1000000) == "1M"
    assert format_cell_count(2500000) == "2.5M"
    logger.info("format_cell_count passed.")
    
    # 2. Test cell ID coding
    logger.info("Testing decode_cell_id_to_int / encode_int_to_cell_id...")
    test_id_str = 'ffkpbaba-1'
    test_id_int = 1437536272
    assert decode_cell_id_to_int(test_id_str) == test_id_int
    assert encode_int_to_cell_id(test_id_int, "1") == test_id_str
    logger.info("cell ID coding passed.")
    
    # 3. Test get_tissue_id_for_path
    logger.info("Testing get_tissue_id_for_path...")
    tis_ids = ["TIS10737-001-001", "TIS200-002"]
    cl_paths = ["/path/to/adata_labels.csv"]
    gp_paths = ["/path/to/TIS10737-001-001_gene_panel.json", "/path/to/TIS200-002_gene_panel.json"]
    
    # Substring matching
    assert get_tissue_id_for_path(gp_paths[0], tis_ids, cl_paths, gp_paths) == "TIS10737-001-001"
    assert get_tissue_id_for_path(gp_paths[1], tis_ids, cl_paths, gp_paths) == "TIS200-002"
    
    # Index-based fallback (no substring in cl_paths[0], maps by index 0)
    assert get_tissue_id_for_path(cl_paths[0], tis_ids, cl_paths, gp_paths) == "TIS10737-001-001"
    
    # Fallback to single tissue
    assert get_tissue_id_for_path("/some/random/file.csv", ["TIS_ONLY"], [], []) == "TIS_ONLY"
    logger.info("get_tissue_id_for_path passed.")
    
    # 4. Test build_celltype_hierarchy
    logger.info("Testing build_celltype_hierarchy...")
    import pandas as pd
    import scanpy as sc
    import scipy.sparse
    
    obs_data = {
        'level1': ['T-cell', 'T-cell', 'B-cell', 'B-cell'],
        'level2': ['CD4+ T', 'CD8+ T', 'Naive B', 'Memory B']
    }
    df = pd.DataFrame(obs_data, index=['cell1', 'cell2', 'cell3', 'cell4'])
    adata_test = sc.AnnData(X=scipy.sparse.csr_matrix((4, 1), dtype=np.float32), obs=df)
    
    hierarchy = build_celltype_hierarchy(adata_test, ['level1', 'level2'])
    expected = {
        'T-cell': {'level2': ['CD4+ T', 'CD8+ T']},
        'B-cell': {'level2': ['Naive B', 'Memory B']}
    }
    assert hierarchy == expected
    
    # Test collision check
    obs_col_data = {
        'level1': ['T-cell', 'T-cell', 'B-cell', 'B-cell'],
        'level2': ['CD4+ T', 'CD8+ T', 'CD4+ T', 'Memory B'] # CD4+ T under both T-cell and B-cell
    }
    df_col = pd.DataFrame(obs_col_data, index=['cell1', 'cell2', 'cell3', 'cell4'])
    adata_col = sc.AnnData(X=scipy.sparse.csr_matrix((4, 1), dtype=np.float32), obs=df_col)
    
    try:
        build_celltype_hierarchy(adata_col, ['level1', 'level2'])
        collision_detected = False
    except ValueError:
        collision_detected = True
    assert collision_detected, "Collision detection in hierarchy failed"
    
    logger.info("build_celltype_hierarchy passed.")
    logger.info("=== All Self-Tests Passed Successfully ===")


def _read_cell_feature_matrix(tissue_id: str, input_dir: str) -> sc.AnnData | None:
    """
    Load the Xenium run's cell_feature_matrix (10x mtx directory or .h5) as a
    cells x genes AnnData. This is the source of the per-cell gene-expression
    counts written to the cells zarr X. Returns None if neither form is found /
    readable.
    """
    cfm_dir = os.path.join(input_dir, "cell_feature_matrix")
    cfm_h5 = os.path.join(input_dir, "cell_feature_matrix.h5")
    try:
        if os.path.isdir(cfm_dir):
            ex = sc.read_10x_mtx(cfm_dir)
        elif os.path.exists(cfm_h5):
            ex = sc.read_10x_h5(cfm_h5)
        else:
            logger.warning(f"[{tissue_id}] No cell_feature_matrix (dir or .h5) under {input_dir}; cannot build cells AnnData.")
            return None
    except Exception as e:
        logger.error(f"[{tissue_id}] Failed to read cell_feature_matrix in {input_dir}: {e}")
        return None
    ex.var_names_make_unique()
    return ex


def _looks_normalized_log1p(X) -> bool:
    """
    Heuristic check for whether a count matrix has already been
    normalized + log1p-transformed. Raw Xenium counts are non-negative
    integers, so an all-integral (sampled) matrix is treated as raw and still
    needs normalize_total + log1p.
    """
    data = X.data if scipy.sparse.issparse(X) else np.asarray(X).ravel()
    if data.size == 0:
        return True  # nothing to transform
    sample = np.asarray(data[:100000], dtype=np.float64)
    return not np.allclose(sample, np.round(sample))


def attach_expression_matrix(
    tissue_id: str,
    input_dir: str,
    base_adata: sc.AnnData,
    barcodes: list,
) -> sc.AnnData:
    """
    Replace the placeholder X with the run's actual per-cell gene-expression
    counts from cell_feature_matrix, dense and normalized + log1p.

    These are the same counts a supplied --anndata stores in its adata.X, so this
    runs whether or not an AnnData object was available. Rows are aligned to
    `barcodes` (the surviving zarr cells, in zarr order); cells missing from the
    matrix are filled with zeros so the row count stays in lockstep with obs and
    the polygon vertices. Obs columns and obsm already on `base_adata` are
    preserved positionally. Returns `base_adata` unchanged if the matrix can't be
    read or the cell counts don't line up.
    """
    ex = _read_cell_feature_matrix(tissue_id, input_dir)
    if ex is None:
        return base_adata

    if len(barcodes) != base_adata.n_obs:
        logger.warning(
            f"[{tissue_id}] surviving cell count ({len(barcodes)}) != existing obs rows "
            f"({base_adata.n_obs}); skipping cell_feature_matrix expression to stay consistent."
        )
        return base_adata

    # normalize + log1p only if the matrix still holds raw integer counts
    if not _looks_normalized_log1p(ex.X):
        logger.info(f"[{tissue_id}] cell_feature_matrix looks like raw counts; running normalize_total + log1p.")
        sc.pp.normalize_total(ex)
        sc.pp.log1p(ex)
    else:
        logger.info(f"[{tissue_id}] cell_feature_matrix already normalized/log1p; skipping transform.")

    # align expression rows to the surviving barcodes (cells missing from the
    # matrix are filled with zeros so row counts stay consistent)
    row_of = {bc: r for r, bc in enumerate(ex.obs_names)}
    src_rows = np.array([row_of.get(bc, -1) for bc in barcodes])
    matched = src_rows >= 0
    n_missing = int((~matched).sum())
    if n_missing:
        logger.warning(f"[{tissue_id}] {n_missing}/{len(barcodes)} cells missing from cell_feature_matrix; filling with zeros.")

    exX = ex.X.tocsr() if scipy.sparse.issparse(ex.X) else scipy.sparse.csr_matrix(ex.X)
    safe_rows = np.where(matched, src_rows, 0)
    Xd = np.asarray(exX[safe_rows].todense(), dtype=np.float32)
    if n_missing:
        Xd[~matched] = 0.0

    # preserve obs columns already built (labels / clustering), positionally, and
    # re-key the index to the surviving barcodes
    new_obs = base_adata.obs.reset_index(drop=True).copy()
    new_obs.index = pd.Index(barcodes, name='cell_id')

    adata = sc.AnnData(X=Xd, obs=new_obs, var=ex.var.copy())
    for k, v in base_adata.obsm.items():
        adata.obsm[k] = v
    adata.uns.update(base_adata.uns)

    logger.info(
        f"[{tissue_id}] Attached cell_feature_matrix expression to cells AnnData: "
        f"{adata.shape[0]} cells x {adata.shape[1]} genes."
    )
    return adata


def add_clustering_and_umap_from_analysis(
    tissue_id: str,
    input_dir: str,
    adata: sc.AnnData,
    barcodes: list,
    annotation_options: list,
) -> sc.AnnData:
    """
    When no --anndata object is available, take the per-cell clustering labels
    and UMAP from the run's own analysis/ outputs instead of the merged labels
    CSV: each analysis/clustering/* folder becomes a categorical obs column and
    analysis/umap/* becomes obsm['X_umap']. Values are aligned to `barcodes`
    (surviving zarr cells, in zarr order); cells absent from a file get 'NA'
    (clustering) or NaN (umap).
    """
    if len(barcodes) != adata.n_obs:
        logger.warning(
            f"[{tissue_id}] surviving cell count ({len(barcodes)}) != obs rows ({adata.n_obs}); "
            f"skipping analysis/ clustering + umap to stay consistent."
        )
        return adata

    # clustering labels -> one categorical obs column per analysis/clustering/* folder
    clustering_dir = os.path.join(input_dir, "analysis", "clustering")
    if os.path.isdir(clustering_dir):
        for sub in sorted(os.listdir(clustering_dir)):
            csv_path = os.path.join(clustering_dir, sub, "clusters.csv")
            if not os.path.isfile(csv_path):
                continue
            try:
                cdf = pd.read_csv(csv_path)
                label_of = dict(zip(cdf['Barcode'].astype(str), cdf['Cluster'].astype(str)))
                adata.obs[sub] = pd.Categorical([label_of.get(bc, 'NA') for bc in barcodes])
                if sub not in annotation_options:
                    annotation_options.append(sub)
            except Exception as e:
                logger.warning(f"[{tissue_id}] Failed to add clustering '{sub}' from {csv_path}: {e}")
    else:
        logger.warning(f"[{tissue_id}] No analysis/clustering directory under {input_dir}.")

    # UMAP -> obsm['X_umap'] (rows missing from the projection become NaN)
    umap_matches = glob.glob(os.path.join(input_dir, "analysis", "umap", "*", "projection.csv"))
    if umap_matches:
        try:
            udf = pd.read_csv(umap_matches[0]).set_index('Barcode')
            coord_cols = [c for c in udf.columns if str(c).upper().startswith('UMAP')]
            adata.obsm['X_umap'] = udf[coord_cols].reindex(barcodes).to_numpy(dtype=np.float32)
        except Exception as e:
            logger.warning(f"[{tissue_id}] Failed to add UMAP from {umap_matches[0]}: {e}")
    else:
        logger.warning(f"[{tissue_id}] No analysis/umap/*/projection.csv under {input_dir}.")

    return adata


def generate_cell_info_zarr(tissue_id: str, cells_zarr_path: str, master_zarr_dir: str, label_arg: str = None, hierarchy_levels: list | None = None, input_dir: str | None = None, anndata_present: bool = True) -> int:
    """Generates cells INSIDE the master OME-Zarr directory."""
    logger.info(f"[{tissue_id}] Generating cells inside master Zarr...")
    
    out_zarr_path = os.path.join(master_zarr_dir, "cells")
    
    if not cells_zarr_path or not os.path.exists(cells_zarr_path):
        logger.error(f"Missing {cells_zarr_path}. Cannot generate cells.")
        return 0

    cell_id_to_lab_hash = {}
    annotation_options = []
    indices_to_drop = []

    logger.info(f"[{tissue_id}] Extracting cell boundaries from {cells_zarr_path}")
    try:
        z_cells = zarr.open(cells_zarr_path, mode='r')
    except Exception as e:
        logger.error(f"[{tissue_id}] Failed to open cells zarr at {cells_zarr_path}: {e}")
        return 0
    
    # Cell-boundary polygons live in different places depending on the Xenium
    # Onboard Analysis (XOA) version:
    #   * pre-v4: a `polygon_sets` group whose members expose `.vertices`
    #             shaped (n_cells, n_vertices, 2).
    #   * v4+:    a top-level `polygon_vertices` array shaped
    #             (n_sets, n_cells, 2 * max_vertices) with the x/y pairs
    #             interleaved per row (plus `polygon_num_vertices` for the real
    #             per-cell vertex counts, which we don't need since the app
    #             renders fixed-size, padded polygons).
    # In both cases the app wants the "Cell boundaries" set (the nucleus
    # expansion), reshaped to (n_cells, n_vertices, 2).
    def _pick_cell_set_index(n_sets):
        display_names = z_cells.attrs.get('polygon_set_display_names')
        if display_names and 'Cell boundaries' in display_names:
            return list(display_names).index('Cell boundaries')
        return 1 if n_sets > 1 else 0

    if hasattr(z_cells, 'polygon_sets') and len(z_cells.polygon_sets) > 0:
        cell_seg_index = _pick_cell_set_index(len(z_cells.polygon_sets))
        try:
            cell_boundaries_data = z_cells.polygon_sets[cell_seg_index].vertices[:]
        except Exception as e:
            logger.error(f"[{tissue_id}] Failed to read vertices from polygon_sets[{cell_seg_index}]: {e}")
            return 0
    elif 'polygon_vertices' in z_cells:
        pv = z_cells['polygon_vertices']
        cell_seg_index = _pick_cell_set_index(pv.shape[0])
        try:
            flat = pv[cell_seg_index]  # (n_cells, 2 * max_vertices), x/y interleaved
        except Exception as e:
            logger.error(f"[{tissue_id}] Failed to read polygon_vertices[{cell_seg_index}]: {e}")
            return 0
        # de-interleave [x0, y0, x1, y1, ...] -> (n_cells, max_vertices, 2)
        cell_boundaries_data = flat.reshape(flat.shape[0], flat.shape[1] // 2, 2)
    else:
        logger.error(
            f"[{tissue_id}] No cell-boundary polygons found in cells zarr {cells_zarr_path} "
            f"(neither pre-v4 'polygon_sets' group nor v4 'polygon_vertices' array)"
        )
        return 0

    if 'cell_id' not in z_cells:
        logger.error(f"[{tissue_id}] 'cell_id' not found in cells zarr. Cannot process cells.")
        return 0

    zarr_cell_ids = z_cells['cell_id'][:]
    # Normalize to the pre-v4 shape (n_cells, 2) = [encoded_int, dataset_suffix].
    # XOA v4+ stores cell_id as a 1D sequential integer array (1..n); the dataset
    # suffix (the trailing "-N" of the Xenium barcode) is implicitly 1 for a
    # single run. encode_int_to_cell_id() then maps id 1 -> 'aaaaaaab-1', etc.,
    # matching cell_feature_matrix / analysis barcodes.
    if zarr_cell_ids.ndim == 1:
        zarr_cell_ids = np.column_stack([
            zarr_cell_ids.astype(np.int64),
            np.ones(len(zarr_cell_ids), dtype=np.int64),
        ])
    n_cells = len(zarr_cell_ids)

    if label_arg:
        if '=' not in label_arg:
            logger.error(f"Invalid label format: '{label_arg}'. Expected format is PATH=BARCODE_COL_NAME. Skipping custom labels.")
            label_arg = None
        else:
            path, barcode_col = label_arg.split('=', 1)
            
            if not os.path.exists(path):
                logger.error(f"Label file not found: {path}. Skipping custom labels.")
                label_arg = None
            else:
                logger.info(f"[{tissue_id}] Loading custom labels from {path}")
                try:
                    df = pd.read_csv(path)
                    
                    if barcode_col not in df.columns:
                        logger.error(f"Label file {path} must contain '{barcode_col}' column. Skipping custom labels.")
                        label_arg = None
                except Exception as e:
                    logger.error(f"[{tissue_id}] Failed to read label CSV file {path}: {e}. Skipping custom labels.")
                    label_arg = None

        if label_arg:
            labels_to_add = [col for col in df.columns if col != barcode_col]
            logger.info(f'labels_to_add: {labels_to_add}')

            adata = sc.AnnData(X=scipy.sparse.csr_matrix((n_cells, 1), dtype=np.float32))
            adata.obs.index = df[barcode_col]

            for label_col in labels_to_add:
                if label_col == 'Unnamed: 0':
                    continue

                cell_id_to_lab_hash[label_col] = df.set_index(barcode_col)[label_col].to_dict()

                matched_lab_labels, indices_to_drop = match_cell_labs_based_on_id(
                    cell_id_to_lab_hash[label_col], label_col, zarr_cell_ids, indices_to_drop)

                if matched_lab_labels and isinstance(matched_lab_labels[0], int):
                    matched_lab_labels = [str(i) for i in matched_lab_labels]
                
                adata.obs[label_col] = matched_lab_labels
                annotation_options.append(label_col)

            # reassemble per-cell UMAP coordinates (carried as X_umap_* columns)
            # into obsm and remove them from the obs annotation columns
            umap_cols = sorted(
                [c for c in adata.obs.columns if c.startswith('X_umap_')],
                key=lambda c: int(c.rsplit('_', 1)[1])
            )
            if umap_cols:
                adata.obsm['X_umap'] = adata.obs[umap_cols].to_numpy(dtype=np.float32)
                adata.obs = adata.obs.drop(columns=umap_cols)
                annotation_options = [a for a in annotation_options if a not in umap_cols]

            # show the primary cell-type annotations at the top of the app
            # dropdown, with everything else preserved in its existing order
            priority_labels = [
                "label_L1", "label_L2", "label_L3",
                "zone_short_name", "zone_long_name",
                "CellTypist_labels",
            ]
            annotation_options = (
                [p for p in priority_labels if p in annotation_options]
                + [a for a in annotation_options if a not in priority_labels]
            )

    if not label_arg:
        adata = sc.AnnData(X=scipy.sparse.csr_matrix((n_cells, 1), dtype=np.float32))

    # Surviving zarr cells, in zarr order, encoded back to Xenium barcodes. Cells
    # not present in the labels (e.g. filtered out upstream) were recorded
    # in indices_to_drop above and are excluded here, so X / obs / polygon
    # vertices all describe the same cells in the same order.
    drop_set = set(indices_to_drop)
    surviving_barcodes = [
        encode_int_to_cell_id(zarr_cell_ids[i][0], zarr_cell_ids[i][1])
        for i in range(n_cells) if i not in drop_set
    ]

    # Without an --anndata object, the clustering labels + UMAP come from the run's
    # own analysis/ outputs rather than the merged labels CSV.
    if not anndata_present and input_dir:
        adata = add_clustering_and_umap_from_analysis(
            tissue_id, input_dir, adata, surviving_barcodes, annotation_options
        )

    # In every case, populate X with the real per-cell gene-expression counts
    # (dense, normalized+log1p) from cell_feature_matrix, replacing the 1-column
    # placeholder. This must happen before the polygon/obs bookkeeping and the
    # zarr write below so the fully-assembled AnnData is what gets persisted.
    if input_dir:
        adata = attach_expression_matrix(tissue_id, input_dir, adata, surviving_barcodes)

    adata.obs['None'] = 'All cells'
    adata.obs['None'] = adata.obs['None'].astype('category')
        
    polygon_offset = int(cell_boundaries_data[0].shape[0])
    adata.uns['polygon_offset'] = polygon_offset

    trimmed_cell_boundaries_data = np.delete(cell_boundaries_data, indices_to_drop, axis=0)
    adata.uns['polygon_vertices'] = trimmed_cell_boundaries_data.flatten()
    
    n_unique_obs = [len(pd.unique(adata.obs[obs])) for obs in adata.obs.columns.tolist()]


    # The custom-labels path drops cells not present in the labels (e.g. cells
    # filtered out upstream): assigning obs.index shrinks obs to the label
    # count while the placeholder X was sized to the full segmentation, leaving
    # AnnData internally inconsistent. The polygon vertices were already trimmed
    # by indices_to_drop above, so resize the placeholder X to match the surviving
    # obs before writing. (The fallback path already builds X at the surviving size.)
    if adata.X is not None and scipy.sparse.issparse(adata.X) and adata.X.shape[0] != adata.n_obs:
        adata.X = scipy.sparse.csr_matrix((adata.n_obs, adata.X.shape[1]), dtype=np.float32)

    # densify (adata.X may already be a dense ndarray from the cell_feature_matrix fallback)
    if adata.X is not None:
        if scipy.sparse.issparse(adata.X):
            adata.X = adata.X.toarray().astype(np.float32)
        else:
            adata.X = np.asarray(adata.X, dtype=np.float32)

    if adata.raw is not None:
        del adata.raw

    if os.path.exists(out_zarr_path):
        try:
            shutil.rmtree(out_zarr_path)
        except Exception as e:
            logger.warning(f"Failed to clear existing cells zarr directory {out_zarr_path}: {e}")

    logger.info(f"[{tissue_id}] Writing anndata to {out_zarr_path}")
    try:
        adata.write_zarr(out_zarr_path, chunks=(adata.shape[0], 5))
    except Exception as e:
        logger.error(f"[{tissue_id}] Failed to write AnnData zarr to {out_zarr_path}: {e}")
        return 0

    try:
        z_out = zarr.open(out_zarr_path, mode='a')
        z_out.attrs.update(z_cells.attrs)
        
        z_out.attrs['polygon_offset'] = polygon_offset
        z_out.attrs['obs_groups'] = adata.obs.columns.tolist()
        z_out.attrs['n_unique_obs'] = n_unique_obs
        z_out.attrs['annotation_dropdown_options'] = ['None'] + annotation_options
        # Gene-name ordering for the columns of X (the dense per-cell expression
        # matrix), so the app can map a gene to its column for "view as counts".
        z_out.attrs['X_gene_names'] = adata.var_names.tolist()

        for obs in z_out.attrs['obs_groups']:
            try:
                cats = z_out.obs[obs].categories[:]
                z_out.obs[obs].attrs['categories'] = cats.tolist()
            except AttributeError:
                pass 

        if hierarchy_levels:
            try:
                celltype_hierarchy = build_celltype_hierarchy(adata, hierarchy_levels)
                z_out.attrs['celltype_hierarchy'] = {'celltype_hierarchy_levels': hierarchy_levels, 'keys': celltype_hierarchy}
            except Exception as e:
                logger.error(f"[{tissue_id}] Failed to build celltype hierarchy: {e}")
                z_out.attrs['celltype_hierarchy'] = {'celltype_hierarchy_levels': [], 'keys': {}}
        else:
            z_out.attrs['celltype_hierarchy'] = {'celltype_hierarchy_levels': [], 'keys': {}}
    except Exception as e:
        logger.error(f"[{tissue_id}] Failed to open or update metadata on the created cells zarr: {e}")
        return 0

    # report the number of cells actually written (after any cells dropped for
    # missing labels), not the full segmentation count
    return adata.n_obs


def process_gene_worker(gene_idx, pos_data, qv_data, positions_group, q_scores_group, compressor):
    positions_group.create_dataset(str(gene_idx), data=pos_data, chunks=True, compressor=compressor)
    q_scores_group.create_dataset(str(gene_idx), data=qv_data, chunks=True, compressor=compressor)


def reformat_and_update_transcripts(tissue_id: str, transcripts_parquet: str, transcripts_zarr_zip: str, master_zarr_dir: str, max_workers: int = 8):
    """Transforms explicit transcripts.parquet to a highly optimized Zarr format INSIDE the master OME-Zarr."""
    logger.info(f"[{tissue_id}] Starting transcripts transformation from Parquet inside master Zarr...")
    
    transcripts_transformed = os.path.join(master_zarr_dir, "transcripts")

    if not transcripts_parquet or not os.path.exists(transcripts_parquet):
        logger.warning(f"[{tissue_id}] Transcripts not found at {transcripts_parquet}. Skipping formatting.")
        return

    if os.path.exists(transcripts_transformed):
        try:
            shutil.rmtree(transcripts_transformed)
        except Exception as e:
            logger.warning(f"Failed to clear existing transcripts directory {transcripts_transformed}: {e}")

    try:
        store = zarr.DirectoryStore(transcripts_transformed)
        zarr_root = zarr.group(store=store, overwrite=True)
        positions_group = zarr_root.create_group('positions')
        q_scores_group = zarr_root.create_group('q_scores')
    except Exception as e:
        logger.error(f"[{tissue_id}] Failed to initialize transcripts Zarr output: {e}")
        return

    try:
        df = pd.read_parquet(transcripts_parquet, columns=['feature_name', 'x_location', 'y_location', 'qv'])
    except Exception as e:
        logger.error(f"[{tissue_id}] Failed to read Parquet file {transcripts_parquet}: {e}")
        return

    if df.empty or 'feature_name' not in df.columns:
        logger.warning(f"[{tissue_id}] Transcripts DataFrame is empty or missing 'feature_name' column. Skipping transcripts formatting.")
        return

    # feature_name may come in as bytes (e.g. object dtype of bytes from some Parquet writers); normalize to str
    if df['feature_name'].map(lambda v: isinstance(v, bytes)).any():
        df['feature_name'] = df['feature_name'].map(lambda v: v.decode('utf-8') if isinstance(v, bytes) else v)

    all_genes = sorted(df['feature_name'].dropna().unique().tolist())
    gene_names = [g for g in all_genes if not (g.lower().startswith('negcontrol') or g.lower().startswith('unassignedcodeword'))]
    num_genes = len(gene_names)

    compressor = numcodecs.Blosc(cname='zstd', clevel=3, shuffle=numcodecs.Blosc.BITSHUFFLE)
    grouped = df.groupby('feature_name')
    processed_count = 0
    
    with ThreadPoolExecutor(max_workers=max_workers) as executor:
        futures = []
        for gene_idx, gene_name in enumerate(gene_names):
            if gene_name in grouped.groups:
                group_df = grouped.get_group(gene_name)
                pos_data = group_df[['x_location', 'y_location']].values.astype(np.float32)
                qv_data = group_df['qv'].values.astype(np.float32)
            else:
                pos_data = np.empty((0, 2), dtype=np.float32)
                qv_data = np.empty((0,), dtype=np.float32)

            futures.append(
                executor.submit(
                    process_gene_worker, 
                    gene_idx, pos_data, qv_data, 
                    positions_group, q_scores_group, compressor
                )
            )

        for future in as_completed(futures):
            future.result()
            processed_count += 1
            if processed_count % 100 == 0 or processed_count == num_genes:
                logger.info(f"[{tissue_id}] Created zarr datasets for {processed_count}/{num_genes} genes")

    positions_group.attrs.update({
        'gene_names': gene_names, 
        'info': 'z.positions[i] contains flat array of x,y coordinates'
    })
    q_scores_group.attrs.update({'gene_names': gene_names})

    if transcripts_zarr_zip and os.path.exists(transcripts_zarr_zip):
        try:
            tz = zarr.open(transcripts_zarr_zip, mode='r')
            zarr_root.attrs.update(tz.attrs)
            zarr_root.attrs["number_genes"] = num_genes

            if 'density' in tz and 'gene' in tz['density']:
                if 'density' not in zarr_root:
                    zarr_root.create_group('density')
                zarr.copy(tz['density/gene'], zarr_root['density'], name='gene', if_exists='replace')
        except Exception as e:
            logger.error(f"[{tissue_id}] Failed to copy from {transcripts_zarr_zip}: {e}")
            
    logger.info(f"[{tissue_id}] Transcripts transformation completed.")




def merge_multiple_ome_tiffs_in_memory(file_paths: list, output_path: str):
    if not file_paths:
        print("Error: No files provided to merge.")
        return

    print(f"Preparing to merge {len(file_paths)} files entirely in RAM...")

    arrays_in_memory = []
    master_ome = None

    # --- 1. LOAD THE FILES & FILTER METADATA ---
    for idx, path in enumerate(file_paths):
        filename = os.path.basename(path)
        print(f"  [{idx + 1}/{len(file_paths)}] Loading {filename}...")
        
        # 1A. Load the physical pixel data
        img_array = tifffile.imread(path, series=0, level=0)
        
        # Ensure consistent shape format: (Channels, Y, X)
        if img_array.ndim == 2:
            img_array = img_array[np.newaxis, :, :]
            
        c_phys = img_array.shape[0]
        arrays_in_memory.append(img_array)

        # 1B. Load the OME-XML metadata
        with tifffile.TiffFile(path) as tif:
            current_ome = from_xml(tif.ome_metadata)

        c_xml = len(current_ome.images[0].pixels.channels)
        
        # 1C. Filter XML channels to match physical channels
        channels_to_add = []
        if c_phys == c_xml:
            # File perfectly matches its XML (e.g., File 5)
            channels_to_add = current_ome.images[0].pixels.channels
        else:
            # Multi-file series (XML has more channels than this physical file)
            matched_c_indices = []
            
            # Search the TiffData tags to find which 'FirstC' belongs to this specific file
            for tiff_data in current_ome.images[0].pixels.tiff_data_blocks:
                if tiff_data.uuid and tiff_data.uuid.file_name == filename:
                    # tiff_data.first_c tells us the exact channel index in the XML
                    matched_c_indices.append(tiff_data.first_c)
            
            # Fallback if filename matching fails
            if not matched_c_indices:
                matched_c_indices = list(range(c_phys))
            
            # Extract ONLY the matched channels
            for c_idx in matched_c_indices[:c_phys]:
                channels_to_add.append(current_ome.images[0].pixels.channels[c_idx])

        # 1D. Splice into Master OME
        if idx == 0:
            master_ome = current_ome
            # Restrict master to ONLY the channels physically present in the first file
            master_ome.images[0].pixels.channels = channels_to_add
        else:
            # Append the exact physical channels
            master_ome.images[0].pixels.channels.extend(channels_to_add)
            
            # Merge structured annotations (MapAnnotations), avoiding duplicates
            if current_ome.structured_annotations:
                if not master_ome.structured_annotations:
                    master_ome.structured_annotations = current_ome.structured_annotations
                else:
                    existing_ids = {ann.id for ann in master_ome.structured_annotations}
                    for ann in current_ome.structured_annotations:
                        if ann.id not in existing_ids:
                            master_ome.structured_annotations.append(ann)

    # Update the master channel count to reflect the true combined total
    master_ome.images[0].pixels.size_c = len(master_ome.images[0].pixels.channels)


    # --- 2. PADDING LOGIC (NumPy) ---
    print("\nAligning spatial dimensions...")
    max_y = max(arr.shape[1] for arr in arrays_in_memory)
    max_x = max(arr.shape[2] for arr in arrays_in_memory)
    
    print(f"Target Canvas Size: Y={max_y}, X={max_x}")
    
    aligned_arrays = []
    for idx, arr in enumerate(arrays_in_memory):
        pad_y = max_y - arr.shape[1]
        pad_x = max_x - arr.shape[2]
        
        if pad_y > 0 or pad_x > 0:
            print(f"  Padding Image {idx+1} with {pad_y} Y-pixels and {pad_x} X-pixels...")
            padded_arr = np.pad(arr, ((0, 0), (0, pad_y), (0, pad_x)), mode='constant', constant_values=0)
            aligned_arrays.append(padded_arr)
        else:
            aligned_arrays.append(arr)


    # --- 3. CONCATENATE & SAVE ---
    print("\nConcatenating numpy arrays in memory...")
    merged_array = np.concatenate(aligned_arrays, axis=0)
    print(f"Final Merged Shape: {merged_array.shape}")

    print(f"Writing merged data to {output_path}...")
    tifffile.imwrite(
        output_path,
        merged_array,
        description=master_ome.to_xml().encode('utf-8'),
        bigtiff=True,
        tile=(512, 512)
    )
        
    print("\nMerge successfully completed!")



def _count_corrupt_tiles(path):
    """
    Decode every JPEG-2000 tile in the full-resolution IFD(s) of a single
    morphology channel file and count how many fail to decode.
 
    Opened with is_ome=False on purpose: that reads THIS file's own tiles
    instead of triggering tifffile's multi-file OME assembly (which would
    re-fail on the whole set). Returns (n_bad, n_total).
    """
    n_bad = 0
    n_total = 0
    with tifffile.TiffFile(path, is_ome=False) as tif:
        fh = tif.filehandle
        for page in tif.pages:
            offsets = page.dataoffsets or ()
            counts = page.databytecounts or ()
            for off, cnt in zip(offsets, counts):
                n_total += 1
                fh.seek(off)
                buf = fh.read(cnt)
                try:
                    imagecodecs.jpeg2k_decode(buf)
                except Exception:
                    n_bad += 1
    return n_bad, n_total
 
 
def _read_channel_names(channel_paths):
    """
    Pull per-channel display names from the master OME-XML (embedded in each
    morphology file). Falls back to 'Channel N'. Returned list is aligned to
    channel_paths order.
    """
    names = []
    try:
        with tifffile.TiffFile(channel_paths[0]) as tif:
            xml = tif.ome_metadata
        if xml:
            root = ET.fromstring(xml)
            ns = {'ome': 'http://www.openmicroscopy.org/Schemas/OME/2016-06'}
            for ch in root.findall('.//ome:Channel', ns):
                names.append(ch.attrib.get('Name') or ch.attrib.get('ID'))
    except Exception:
        names = []
    while len(names) < len(channel_paths):
        names.append(f"Channel {len(names)}")
    return names[:len(channel_paths)]
 
 
def process_image_and_metadata_xoa_3(tissue_id: str, morphology_dir: str, target_dir: str):
    """
    Validate morphology_focus_0000..000N, drop any channel with corrupt tiles,
    merge the survivors into a single OME-TIFF, and convert to OME-Zarr.
 
    `morphology_dir` is the directory containing the
    morphology_focus_*.ome.tif channel files.
    """
    if not morphology_dir or not os.path.isdir(morphology_dir):
        logger.error(f"[{tissue_id}] morphology dir missing: {morphology_dir}")
        return
 
    channel_paths = sorted(glob.glob(
        os.path.join(morphology_dir, "morphology_focus_*.ome.tif")
    ))
    if not channel_paths:
        logger.error(f"[{tissue_id}] no morphology_focus_*.ome.tif in {morphology_dir}")
        return
 
    all_names = _read_channel_names(channel_paths)
 
    # 0. VALIDATE EACH CHANNEL — exclude any that has even one corrupt tile
    good_paths = []
    good_names = []
    for idx, p in enumerate(channel_paths):
        try:
            n_bad, n_total = _count_corrupt_tiles(p)
        except Exception as e:
            logger.error(f"[{tissue_id}] could not validate {os.path.basename(p)}: {e}")
            continue
        if n_bad == 0:
            good_paths.append(p)
            good_names.append(all_names[idx] if idx < len(all_names) else f"Channel {idx}")
            logger.info(f"[{tissue_id}] channel {idx} OK ({n_total} tiles): {os.path.basename(p)}")
        else:
            logger.warning(
                f"[{tissue_id}] EXCLUDING channel {idx} — {n_bad}/{n_total} corrupt tiles: "
                f"{os.path.basename(p)}"
            )
 
    if not good_paths:
        logger.error(f"[{tissue_id}] no intact channels — aborting")
        return
    logger.info(f"[{tissue_id}] keeping {len(good_paths)}/{len(channel_paths)} channels: {good_names}")
 
    # 1. THUMBNAILS (intact channels only)
    thumbs = []
    vmaxes = []
    step = 50
 
    def get_vmax(thumb_array):
        if thumb_array.size == 0:
            return 1.0
        try:
            vmax = np.percentile(thumb_array, 99.5)
        except Exception:
            vmax = 0.0
        # Hard failsafe to prevent Viv WebGL from crashing via division by zero
        if pd.isna(vmax) or vmax <= 0:
            try:
                vmax = np.max(thumb_array)
            except Exception:
                vmax = 1.0
        return vmax if (not pd.isna(vmax) and vmax > 0) else 1.0
 
    try:
        for i, p in enumerate(good_paths):
            logger.info(f"[{tissue_id}]   Thumbnailing channel {i} ({good_names[i]})...")
            with tifffile.TiffFile(p, is_ome=False) as tif:
                series = tif.series[0]
                img = da.from_delayed(
                    dask.delayed(series.asarray)(),
                    shape=series.shape,
                    dtype=series.dtype,
                )
                img2d = img if img.ndim == 2 else img.reshape(series.shape[-2], series.shape[-1])
                thumb = img2d[::step, ::step].compute()
            thumbs.append(thumb)
            vmaxes.append(get_vmax(thumb))
    except Exception as e:
        logger.error(f"[{tissue_id}] Failed to build thumbnails: {e}")
        return
 
    # 2. GENERATE THUMBNAIL PNG
    thumb_img = None
    if thumbs:
        try:
            height, width = thumbs[0].shape
            base_rgb = np.zeros((height, width, 3), dtype=np.float32)
 
            if len(thumbs) > 0:
                base_rgb[:, :, 2] = np.clip(thumbs[0] / vmaxes[0], 0, 1)  # Blue
            if len(thumbs) > 1:
                base_rgb[:, :, 1] = np.clip(thumbs[1] / vmaxes[1], 0, 1)  # Green
            if len(thumbs) > 2:
                red_sum = np.zeros((height, width), dtype=np.float32)
                red_vmax_sum = 0
                for i in range(2, len(thumbs)):
                    red_sum += thumbs[i]
                    red_vmax_sum += vmaxes[i]
                red_vmax = red_vmax_sum / (len(thumbs) - 2) if (len(thumbs) - 2) > 0 else 1
                base_rgb[:, :, 0] = np.clip(red_sum / red_vmax, 0, 1)  # Red
 
            final_uint8 = (base_rgb * 255).astype(np.uint8)
            thumb_img = Image.fromarray(final_uint8)
        except Exception as e:
            logger.warning(f"[{tissue_id}] Failed to generate colorful thumbnail: {e}")
 
    # 3. CHANNEL NAMES come from the validated set
    channel_names = good_names
 
    # 4. MERGE INTACT CHANNELS INTO ONE OME-TIFF (one channel at a time = low memory)
    merged_path = os.path.join(target_dir, f"{tissue_id}-merged.ome.tif")
    if os.path.exists(merged_path):
        try:
            os.remove(merged_path)
        except Exception as e:
            logger.warning(f"[{tissue_id}] could not remove stale merged file: {e}")
 
    with tifffile.TiffFile(good_paths[0], is_ome=False) as tif:
        s0 = tif.series[0]
        H, W = s0.shape[-2], s0.shape[-1]
        merged_dtype = s0.dtype
 
    # Create an empty, memory-mapped, uncompressed OME-TIFF and fill it one
    # channel at a time. This avoids tifffile's iterator-based write (which
    # raised "generator raised StopIteration" from inside tifffile's own write
    # machinery, not from our read) and keeps peak RAM at about one channel.
    try:
        merged = tifffile.memmap(
            merged_path,
            shape=(len(good_paths), H, W),
            dtype=merged_dtype,
            bigtiff=True,
            ome=True,
            photometric='minisblack',
            metadata={'axes': 'CYX', 'Channel': {'Name': good_names}},
        )
        for n, p in enumerate(good_paths):
            logger.info(f"[{tissue_id}]   Merging channel {n} ({good_names[n]})...")
            with tifffile.TiffFile(p, is_ome=False) as tif:
                arr = tif.series[0].asarray()
            if arr.ndim != 2:
                arr = np.squeeze(arr)
            merged[n] = arr
            del arr
            merged.flush()
        del merged
    except Exception as e:
        logger.error(f"[{tissue_id}] Failed to merge intact channels: {e}")
        return
 
    source_file_path = merged_path
 
    # 5. RUN BIOFORMATS2RAW TO GENERATE ZARR PYRAMIDS
    zarr_out = f"{tissue_id}-spatial-viz.zarr"
    zarr_out_path = os.path.join(target_dir, zarr_out)
 
    if os.path.exists(zarr_out_path):
        try:
            shutil.rmtree(zarr_out_path)
        except Exception as e:
            logger.warning(f"Failed to clear existing OME-Zarr directory {zarr_out_path}: {e}")
 
    logger.info(f"[{tissue_id}] Starting bioformats2raw conversion...")
    bash_script = f"""
    cd "{target_dir}"
    # point JNA at the conda env's lib (sibling of bioformats2raw's bin) so the
    # native blosc library is found on any platform
    export JAVA_OPTS="$JAVA_OPTS -Djna.library.path=$(dirname "$(dirname "$(command -v bioformats2raw)")")/lib"
    bioformats2raw "{source_file_path}" {zarr_out} --max-workers 8 -p
    """
    try:
        subprocess.run(bash_script, shell=True, check=True, executable='/bin/bash')
    except subprocess.CalledProcessError as e:
        logger.error(f"[{tissue_id}] bioformats2raw failed: {e}")
        return
 
    if not os.path.exists(zarr_out_path):
        logger.error(f"[{tissue_id}] bioformats2raw completed but output {zarr_out_path} not created!")
        return
 
    # merged intermediate is no longer needed once the zarr exists
    try:
        os.remove(merged_path)
    except Exception:
        pass
 
    # 6. INJECT ZATTRS & THUMBNAIL
    zattrs_path = os.path.join(zarr_out_path, "0", ".zattrs")
    DEFAULT_HEX_COLORS = ["001AFF", "00FF00", "FF0000", "FFFF00", "00FFFF", "FF00FF"]
 
    if not os.path.exists(zattrs_path):
        matches = glob.glob(os.path.join(zarr_out_path, "**", ".zattrs"), recursive=True)
        if matches:
            zattrs_path = matches[0]
        else:
            logger.error(f"[{tissue_id}] Could not find .zattrs in {zarr_out_path}")
            return
 
    if os.path.exists(zattrs_path):
        try:
            with open(zattrs_path, "r") as f:
                zattrs = json.load(f)
 
            omero_channels = []
            for i in range(len(thumbs)):
                hex_color = DEFAULT_HEX_COLORS[i % len(DEFAULT_HEX_COLORS)]
                ch_name = channel_names[i] if i < len(channel_names) else f"Channel {i}"
                win_end = float(vmaxes[i])
 
                omero_channels.append({
                    "active": True,
                    "coefficient": 1.0,
                    "color": hex_color,
                    "family": "linear",
                    "inverted": False,
                    "label": ch_name,
                    "window": {"min": 0, "max": 20000, "start": 1, "end": win_end},
                })
 
            zattrs["omero"] = {
                "version": "0.4",
                "name": "Tissue Image",
                "channels": omero_channels,
            }
 
            with open(zattrs_path, "w") as f:
                json.dump(zattrs, f, indent=4)
 
            logger.info(f"[{tissue_id}] Successfully injected precision .zattrs metadata.")
 
            if thumb_img is not None:
                thumb_path = os.path.join(zarr_out_path, "thumbnail.png")
                max_dim = 512
                if max(thumb_img.width, thumb_img.height) > max_dim:
                    scale = max_dim / max(thumb_img.width, thumb_img.height)
                    thumb_img = thumb_img.resize(
                        (max(1, int(thumb_img.width * scale)), max(1, int(thumb_img.height * scale))),
                        Image.LANCZOS,
                    )
                thumb_img.save(thumb_path)
 
            ome_dir = os.path.join(zarr_out_path, "OME")
            if os.path.exists(ome_dir):
                shutil.rmtree(ome_dir)
 
        except Exception as e:
            logger.error(f"[{tissue_id}] Failed to inject metadata: {e}")
 
 



def process_image_and_metadata_xoa_4_plus(tissue_id: str, source_file_path: str, target_dir: str, skip_omeconvert: bool = False):
    """
    For ome-tiff files from Xenium Onboard Analysis (XOA) >= v4.

    Rewrites the OME-TIFF natively using OpenCV and tifffile,
    then processes the rewritten file with bioformats2raw.

    When skip_omeconvert is True (custom images passed via --ome-tiff-image),
    the omeconvert.py rewrite is bypassed and bioformats2raw runs directly on
    the source file. Custom images are not guaranteed to satisfy omeconvert.py's
    assumptions (e.g. its pyramid downsampler only handles <=4 channels), so we
    feed them to bioformats2raw as-is.
    """
    if not source_file_path or not os.path.exists(source_file_path):
        logger.error(f"[{tissue_id}] Source path missing: {source_file_path}")
        return

    if skip_omeconvert:
        logger.info(f"[{tissue_id}] Custom --ome-tiff-image: skipping omeconvert.py, using source file directly.")
        merged_tiff = source_file_path
    else:
        logger.info(f"[{tissue_id}] Running omeconvert.py...")
        omeconvert = os.path.join(os.path.dirname(os.path.abspath(__file__)), "omeconvert.py")
        bash_script = f"python {omeconvert} {source_file_path}"
        merged_tiff = source_file_path.replace('.ome.tif', '.ome.ome.tif') # this is what 10x names it. Not sure why

        try:
            subprocess.run(bash_script, shell=True, check=True, executable='/bin/bash')
            logger.info(f"[{tissue_id}] omeconvert.py channel merging complete!")
        except subprocess.CalledProcessError as e:
            logger.error(f"[{tissue_id}] omeconvert.py failed: {e}")

    zarr_out = f"{tissue_id}-spatial-viz.zarr"

    if not os.path.exists(merged_tiff):
        logger.error(
            f"[{tissue_id}] Converted image {merged_tiff} was not produced (see omeconvert.py "
            f"error above); skipping bioformats2raw for this tissue."
        )
        return zarr_out

    zarr_out_path = os.path.join(target_dir, zarr_out)
    
    if os.path.exists(zarr_out_path):
        shutil.rmtree(zarr_out_path)

    logger.info(f"[{tissue_id}] Running simple bioformats2raw conversion...")
    bash_script = f"""
    cd "{target_dir}"
    # point JNA at the conda env's lib (sibling of bioformats2raw's bin) so the
    # native blosc library is found on any platform
    export JAVA_OPTS="$JAVA_OPTS -Djna.library.path=$(dirname "$(dirname "$(command -v bioformats2raw)")")/lib"
    bioformats2raw "{merged_tiff}" {zarr_out} -p
    """
    
    try:
        subprocess.run(bash_script, shell=True, check=True, executable='/bin/bash')
        logger.info(f"[{tissue_id}] bioformats2raw conversion complete!")
    except subprocess.CalledProcessError as e:
        logger.error(f"[{tissue_id}] bioformats2raw failed: {e}")

    return zarr_out


def finalize_zarr_metadata_and_thumbnail(zarr_dir: str):
    """
    Updates the OME-Zarr .zattrs with new colors and data-driven contrast limits.
    Extracts the highest pyramid level to generate and save a composite RGB thumbnail.
    """
    zattrs_path = os.path.join(zarr_dir, "0", ".zattrs")
    
    if not os.path.exists(zattrs_path):
        print(f"Could not find .zattrs at {zattrs_path}")
        return

    with open(zattrs_path, 'r') as f:
        zattrs = json.load(f)
        
    # Target Hex Colors: Blue, Green, Pink, Yellow
    target_colors = ["0000FF", "00FF00", "FF00FF", "FFFF00"]
    
    # Corresponding RGB multipliers for building the thumbnail
    rgb_multipliers = [
        (0, 0, 1), # Blue
        (0, 1, 0), # Green
        (1, 0, 1), # Pink
        (1, 1, 0)  # Yellow
    ]
    
    # Identify available scale levels from the multiscales metadata
    datasets = zattrs["multiscales"][0]["datasets"]
    paths = [d["path"] for d in datasets]
    
    # To calculate contrast limits quickly without maxing out RAM, 
    # we use a middle pyramid resolution. For the thumbnail, we use the smallest level.
    contrast_level = paths[len(paths) // 2] 
    thumb_level = paths[-1]
    
    # Open the Zarr array
    store = zarr.DirectoryStore(os.path.join(zarr_dir, "0"))
    root = zarr.group(store=store)
    
    contrast_data = root[contrast_level]
    thumb_data = root[thumb_level]
    
    # Create an empty RGB array based on the thumbnail's spatial dimensions.
    # OME-Zarr shape standard is usually (t, c, z, y, x)
    _, _, _, h, w = thumb_data.shape
    thumbnail_rgb = np.zeros((h, w, 3), dtype=np.float32)
    
    channels = zattrs['omero']['channels']
    
    for i, channel in enumerate(channels):
        # 1. Apply new colors
        if i < len(target_colors):
            channel['color'] = target_colors[i]
            
        # 2. Calculate data-driven contrast limits
        # Extract the 2D slice for this specific channel (t=0, c=i, z=0)
        data_slice = contrast_data[0, i, 0, :, :]
        
        c_min = float(np.min(data_slice))
        c_max = float(np.max(data_slice))
        
        # Use 1st and 99th percentiles to avoid extreme bright/dark outliers
        c_start = float(np.percentile(data_slice, 1))
        c_end = float(np.percentile(data_slice, 99))
        
        # Safety fallback if the channel is completely uniform/blank
        if c_start == c_end:
            c_end = c_start + 1.0
            
        channel['window']['min'] = int(c_min * 0.66)
        channel['window']['max'] = int(c_max * 0.66)
        channel['window']['start'] = c_start
        channel['window']['end'] = c_end
        
        # 3. Build the composite Thumbnail
        if i < len(rgb_multipliers):
            t_slice = thumb_data[0, i, 0, :, :].astype(np.float32)
            
            # Normalize the thumbnail slice using our new contrast limits
            norm_slice = np.clip((t_slice - c_start) / (c_end - c_start), 0, 1)
            
            # Blend into the RGB array
            r_mult, g_mult, b_mult = rgb_multipliers[i]
            thumbnail_rgb[:, :, 0] += norm_slice * r_mult
            thumbnail_rgb[:, :, 1] += norm_slice * g_mult
            thumbnail_rgb[:, :, 2] += norm_slice * b_mult

    # Overwrite the updated metadata back to the .zattrs file
    with open(zattrs_path, 'w') as f:
        json.dump(zattrs, f, indent=2)

    # Scale the RGB image back to 8-bit, clip bounds, and save as PNG
    thumbnail_rgb = np.clip(thumbnail_rgb * 255, 0, 255).astype(np.uint8)
    img = Image.fromarray(thumbnail_rgb)
    max_dim = 512
    if max(img.width, img.height) > max_dim:
        scale = max_dim / max(img.width, img.height)
        img = img.resize(
            (max(1, int(img.width * scale)), max(1, int(img.height * scale))),
            Image.LANCZOS,
        )
    img.save(os.path.join(zarr_dir, "thumbnail.png"))

    return [{"label": ch.get("label", f"Channel {i}"), "color": ch.get("color", "FFFFFF"),
             "active": ch.get("active", True), "window": ch["window"]}
            for i, ch in enumerate(channels) if "window" in ch]
        
        

def read_channels_from_zarr(zarr_dir: str) -> list:
    """
    Read channel contrast info from an already-finalized zarr's omero .zattrs.
    Returns a list of {label, color, active, window} dicts, or [] if unavailable.
    """
    zattrs_path = os.path.join(zarr_dir, "0", ".zattrs")
    if not os.path.exists(zattrs_path):
        matches = glob.glob(os.path.join(zarr_dir, "**", ".zattrs"), recursive=True)
        if not matches:
            return []
        zattrs_path = matches[0]
    try:
        with open(zattrs_path) as f:
            zattrs = json.load(f)
        return [
            {"label": ch.get("label", f"Channel {i}"), "color": ch.get("color", "FFFFFF"),
             "active": ch.get("active", True), "window": ch["window"]}
            for i, ch in enumerate(zattrs.get("omero", {}).get("channels", []))
            if "window" in ch
        ]
    except Exception as e:
        logger.warning(f"Could not read channel info from {zattrs_path}: {e}")
        return []


def count_cells_in_zarr(master_zarr_dir: str) -> int:
    """
    Read the number of cells from an already-generated cells AnnData zarr,
    without modifying anything. Returns 0 if it can't be determined.
    """
    cells_path = os.path.join(master_zarr_dir, "cells")
    if not os.path.exists(cells_path):
        return 0
    try:
        z = zarr.open(cells_path, mode='r')
        # AnnData stores X (sparse) with a 'shape' attr = [n_obs, n_vars]
        if 'X' in z and 'shape' in z['X'].attrs:
            return int(z['X'].attrs['shape'][0])
        # Fallback: length of the obs index array
        if 'obs' in z:
            obs = z['obs']
            idx_key = obs.attrs.get('_index', '_index')
            if idx_key in obs:
                return int(len(obs[idx_key]))
    except Exception as e:
        logger.warning(f"Could not read cell count from {cells_path}: {e}")
    return 0


def add_obs_column(
    processed_data_path: str,
    column_name: str,
    values,
    column_type: str | None = None,
    annotation_dropdown: bool = True,
) -> None:
    """
    Add a single obs column to an already-processed cells zarr without reprocessing.

    Parameters
    ----------
    processed_data_path : str
        Path to the processed data directory that contains a ``cells`` sub-zarr
        (i.e. the ``{tissue_id}-spatial-viz.zarr`` folder, or the ``cells`` zarr itself).
    column_name : str
        Name of the new obs column.  Must not already exist in the zarr.
    values : list or array-like
        Per-cell values aligned to the existing cell order.
    column_type : str or None
        ``'continuous'`` stores values as a plain numeric 1-D array.
        ``'categorical'`` stores values as a codes + categories group matching
        AnnData's zarr encoding.  When ``None`` (default), the type is inferred
        from the array dtype: float/int → continuous, everything else → categorical.
    annotation_dropdown : bool
        When True (default), append ``column_name`` to the zarr's
        ``annotation_dropdown_options`` attribute so the app exposes it.

    Raises
    ------
    ValueError
        If the cell count in ``values`` does not match the zarr, if
        ``column_name`` already exists, or if ``column_type`` is not one of
        ``'continuous'``, ``'categorical'``, or ``None``.
    FileNotFoundError
        If the cells zarr cannot be found at the given path.
    """
    if column_type is not None and column_type not in ('continuous', 'categorical'):
        raise ValueError(
            f"column_type must be 'continuous', 'categorical', or None; got '{column_type}'"
        )

    # Accept either the master zarr dir or the cells zarr directly
    if os.path.basename(processed_data_path) == "cells":
        cells_path = processed_data_path
    else:
        cells_path = os.path.join(processed_data_path, "cells")

    if not os.path.exists(cells_path):
        raise FileNotFoundError(f"cells zarr not found at {cells_path}")

    z = zarr.open(cells_path, mode='a')

    if 'obs' not in z:
        raise ValueError(f"cells zarr at {cells_path} has no 'obs' group")

    obs = z['obs']

    if column_name in obs:
        raise ValueError(
            f"Column '{column_name}' already exists in obs. "
            "Remove it first or choose a different name."
        )

    # Determine existing cell count
    idx_key = obs.attrs.get('_index', '_index')
    if idx_key in obs:
        n_cells = len(obs[idx_key])
    else:
        raise ValueError("Cannot determine cell count: obs has no index array.")

    values = np.asarray(values)
    if len(values) != n_cells:
        raise ValueError(
            f"Length of values ({len(values)}) does not match cell count ({n_cells})."
        )

    # Resolve whether to write as continuous or categorical
    if column_type == 'continuous':
        is_categorical = False
    elif column_type == 'categorical':
        is_categorical = True
    else:
        is_categorical = not (
            np.issubdtype(values.dtype, np.floating) or np.issubdtype(values.dtype, np.integer)
        )

    if not is_categorical:
        # Continuous numeric column — plain 1-D array
        obs.create_dataset(column_name, data=values, chunks=True, overwrite=False)
        obs[column_name].attrs.update({
            'encoding-type': 'array',
            'encoding-version': '0.2.0',
        })
    else:
        # Categorical string column — codes + categories group
        str_values = np.asarray(values, dtype=str)
        categories, inverse = np.unique(str_values, return_inverse=True)
        codes = inverse.astype(np.int8 if len(categories) <= 127 else np.int16)

        cat_group = obs.require_group(column_name)
        cat_group.attrs.update({
            'encoding-type': 'categorical',
            'encoding-version': '0.2.0',
            'ordered': False,
            # The app (CellsLayer.tsx) detects categorical columns by finding
            # the category list in the group attrs, mirroring what the main
            # pipeline writes after anndata export.
            'categories': categories.tolist(),
        })
        # categories must be a variable-length UTF-8 object array (vlen-utf8
        # filter) — this is what anndata's zarr writer produces and what
        # zarrita expects when decoding categorical columns.
        cats_obj = np.array(categories.tolist(), dtype=object)
        cat_group.create_dataset(
            'categories',
            data=cats_obj,
            dtype=object,
            chunks=True,
            overwrite=False,
            filters=[numcodecs.VLenUTF8()],
        )
        cat_group['categories'].attrs.update({
            'encoding-type': 'string-array',
            'encoding-version': '0.2.0',
        })
        cat_group.create_dataset('codes', data=codes, chunks=True, overwrite=False)
        cat_group['codes'].attrs.update({
            'encoding-type': 'array',
            'encoding-version': '0.2.0',
        })

    # Update top-level zarr metadata
    obs_groups = list(z.attrs.get('obs_groups', []))
    n_unique_obs = list(z.attrs.get('n_unique_obs', []))
    n_unique = int(len(np.unique(values)))
    if column_name not in obs_groups:
        obs_groups.append(column_name)
        n_unique_obs.append(n_unique)
        z.attrs['obs_groups'] = obs_groups
        z.attrs['n_unique_obs'] = n_unique_obs

    if annotation_dropdown:
        dropdown = list(z.attrs.get('annotation_dropdown_options', []))
        if column_name not in dropdown:
            dropdown.append(column_name)
            z.attrs['annotation_dropdown_options'] = dropdown

    zarr.consolidate_metadata(cells_path)

    # If this tissue's entry in tissue-set-manifest.json carries an
    # "obsColumnsToKeep" allowlist, the app hides any column not listed there —
    # so the new column must be appended or it will never show in the dropdown.
    # (No allowlist → all columns shown → nothing to do.)
    zarr_dir = os.path.dirname(cells_path)
    suffix = "-spatial-viz.zarr"
    manifest_path = os.path.join(os.path.dirname(zarr_dir), "tissue-set-manifest.json")
    if os.path.basename(zarr_dir).endswith(suffix) and os.path.exists(manifest_path):
        tissue_id = os.path.basename(zarr_dir)[: -len(suffix)]
        try:
            with open(manifest_path) as f:
                manifest = json.load(f)
            keep = manifest.get(tissue_id, {}).get("obsColumnsToKeep")
            if isinstance(keep, list) and column_name not in keep:
                keep.append(column_name)
                with open(manifest_path, "w") as f:
                    json.dump(manifest, f, indent=4)
                logger.info(
                    f"Appended '{column_name}' to obsColumnsToKeep for {tissue_id} in {manifest_path}"
                )
        except Exception as e:
            logger.warning(f"Could not update obsColumnsToKeep in {manifest_path}: {e}")

    logger.info(
        f"Added obs column '{column_name}' ({n_unique} unique values) to {cells_path}"
    )



def generate_manifest_only(directory: str, description: str = ""):
    """
    Regenerate ONLY tissue-set-manifest.json by reading the already-processed
    {tissue_id}-spatial-viz.zarr folders in `directory`. Performs no data
    conversion and writes nothing except the manifest itself.

    For each zarr, the entry is rebuilt from what is persisted on disk:
      - tissue_id:        the zarr folder name ({tissue_id}-spatial-viz.zarr)
      - species,
        tissueType,
        platform:    from the zarr's gene_panel.json (payload.panel /
                     payload.chemistry)
      - nCells:      counted from the zarr's cells store
      - description: the `description` argument (empty if not provided), applied
                     to every tissue card
    """
    if not os.path.isdir(directory):
        logger.error(f"--manifest directory does not exist: '{directory}'")
        return

    suffix = "-spatial-viz.zarr"
    zarr_dirs = sorted(
        d for d in glob.glob(os.path.join(directory, f"*{suffix}")) if os.path.isdir(d)
    )
    if not zarr_dirs:
        logger.warning(f"No *{suffix} directories found in {directory}.")
        return

    logger.info(f"=== Generating manifest only for {len(zarr_dirs)} zarr(s) in {directory} ===")

    tissue_set_metadata = {}
    for zarr_dir in zarr_dirs:
        tissue_id = os.path.basename(zarr_dir)[: -len(suffix)]

        species = "Unknown"
        tissue_type = "Unknown Type"
        platform = "Xenium"
        
        # get info from gene panel (if it exists)
        gene_panel = os.path.join(zarr_dir, "gene_panel.json")
        if os.path.exists(gene_panel):
            try:
                with open(gene_panel, 'r') as f:
                    gp_data = json.load(f)
                payload = gp_data.get("payload", {})
                panel_info = payload.get("panel", {})
                species = panel_info.get("species", species)
                tissue_type = panel_info.get("tissue", tissue_type)
                chem_version = payload.get("chemistry", {}).get("version")
                if chem_version:
                    platform = f"Xenium {chem_version}"
            except Exception as e:
                logger.warning(f"[{tissue_id}] Failed to parse {gene_panel}: {e}")
        else:
            logger.warning(f"[{tissue_id}] No gene_panel.json found in {zarr_dir}.")

        n_cells = count_cells_in_zarr(zarr_dir)

        tissue_set_metadata[tissue_id] = {
            # the zarr folder name is the tissue ID, so it is the label
            "majorLabel": tissue_id,
            "description": description,
            "nCells": format_cell_count(n_cells),
            "filterableMetadata": {
                "tissueType": tissue_type,
                "platform": platform,
                "species": species
            },
            "channels": read_channels_from_zarr(zarr_dir),
        }

    tissue_set_path = os.path.join(directory, "tissue-set-manifest.json")
    with open(tissue_set_path, "w") as ts_file:
        json.dump(tissue_set_metadata, ts_file, indent=4)

    logger.info(f"Generated manifest file: {tissue_set_path}")
    logger.info("=== Manifest Generation Completed ===")
    
    return


def extract_dir_if_tarred(path: str, staging_dir: str) -> str | None:
    """
    Resolve a --dirs entry to a xenium run output directory.

    If `path` is already a directory it is returned unchanged. If it is a tar
    archive (.tar, .tar.gz, or .tgz) it is extracted into <staging_dir>/<archive
    name> and that directory is returned.

    Xenium tarballs wrap the output in a single top-level folder; that wrapper is
    flattened so the files live directly under the returned directory (e.g.
    <dir>/gene_panel.json) rather than one level deeper.

    Returns None if `path` is neither a directory nor a supported archive, or if
    extraction fails.
    """
    if os.path.isdir(path):
        return path

    lower = path.lower()
    if lower.endswith('.tar.gz'):
        flag, name = '-xzf', os.path.basename(path)[:-7]
    elif lower.endswith('.tgz'):
        flag, name = '-xzf', os.path.basename(path)[:-4]
    elif lower.endswith('.tar'):
        flag, name = '-xf', os.path.basename(path)[:-4]
    else:
        logger.error(f"--dirs entry is neither a directory nor a .tar/.tar.gz/.tgz archive: '{path}'")
        return None

    os.makedirs(staging_dir, exist_ok=True)
    dest = os.path.join(staging_dir, name)
    # Clear any prior extraction so re-runs don't mix old and new contents.
    if os.path.exists(dest):
        shutil.rmtree(dest)
    os.makedirs(dest, exist_ok=True)
    logger.info(f"Extracting tar archive '{path}' -> '{dest}'")
    try:
        subprocess.run(f'tar {flag} "{path}" -C "{dest}"', shell=True, check=True, executable='/bin/bash')
    except subprocess.CalledProcessError as e:
        logger.error(f"Failed to extract '{path}': {e}")
        return None

    def has_markers(d: str) -> bool:
        return any(os.path.exists(os.path.join(d, m)) for m in XENIUM_OUTPUT_MARKERS)

    # Flatten a single wrapper directory so the xenium files sit directly under
    # `dest` (not dest/<wrapper>/...). Only fires when dest holds exactly one
    # entry, a directory, and the markers aren't already at the root.
    if not has_markers(dest):
        entries = os.listdir(dest)
        subdirs = [e for e in entries if os.path.isdir(os.path.join(dest, e))]
        if len(entries) == 1 and len(subdirs) == 1:
            tmp = dest + ".__unwrap"
            if os.path.exists(tmp):
                shutil.rmtree(tmp)
            os.rename(dest, tmp)                              # dest -> dest.__unwrap
            os.rename(os.path.join(tmp, subdirs[0]), dest)   # wrapper -> dest
            os.rmdir(tmp)

    return dest


def split_anndata_by_sample(
    anndata_path: str,
    tissue_ids: list[str],
    obs_dfs: dict,
    tissues_with_anndata: set,
) -> None:
    """
    Load a single combined AnnData object and split it into per-tissue obs
    DataFrames using the 'sample' obs column.

    Each input dir corresponds to exactly one sample id: the 'sample' obs values
    are the tissue IDs, so each split is keyed into `obs_dfs` by the tissue ID
    matching its sample value. Cells whose sample matches no --tissue-ids entry
    are skipped.

    Mirrors the per-tissue h5ad handling done inline in main(): all obs columns
    are carried through, the obs index (the cell barcode) is renamed to
    'cell_id' for downstream merging, and any obsm['X_umap'] is unpacked into
    X_umap_* columns (later reassembled into obsm by generate_cell_info_zarr).
    """
    print(f"----- Reading AnnData object {anndata_path} -----")
    try:
        adata = sc.read_h5ad(anndata_path)
    except Exception as e:
        logger.error(f"Failed to read AnnData object '{anndata_path}': {e}")
        return

    # When there is exactly one tissue and one AnnData, splitting by 'sample' is
    # unnecessary. Use the whole object directly, keyed to the single tissue ID.
    single_sample = (
        'sample' not in adata.obs.columns
        or len(adata.obs['sample'].astype(str).unique()) == 1
    )
    if len(tissue_ids) == 1 and single_sample:
        tissue_id = tissue_ids[0]
        df_h5ad = adata.obs.copy()
        df_h5ad.index.name = 'cell_id'
        if 'cell_id' in df_h5ad.columns:
            df_h5ad = df_h5ad.drop(columns='cell_id')
        umap = np.asarray(adata.obsm['X_umap']) if 'X_umap' in adata.obsm else None
        if umap is not None:
            for i in range(umap.shape[1]):
                df_h5ad[f'X_umap_{i}'] = umap[:, i]
        obs_dfs.setdefault(tissue_id, []).append(df_h5ad)
        tissues_with_anndata.add(tissue_id)
        logger.info(f"Single tissue/AnnData: assigned all {df_h5ad.shape[0]} cells to {tissue_id}")
        return

    if 'sample' not in adata.obs.columns:
        logger.error(
            f"AnnData object '{anndata_path}' has no 'sample' obs column; "
            f"cannot split it into per-tissue objects."
        )
        return

    sample_vals = adata.obs['sample'].astype(str)
    umap = np.asarray(adata.obsm['X_umap']) if 'X_umap' in adata.obsm else None

    for sample_id in sample_vals.unique():
        if sample_id not in tissue_ids:
            logger.warning(
                f"Sample '{sample_id}' in the AnnData object does not match any "
                f"tissue ID / input dir; skipping those cells."
            )
            continue
        tissue_id = sample_id

        mask = (sample_vals == sample_id).to_numpy()
        df_h5ad = adata.obs.loc[mask].copy()
        # the split key is constant within a tissue; drop it so it isn't surfaced
        # as an annotation option in the app
        df_h5ad = df_h5ad.drop(columns='sample')
        df_h5ad.index.name = 'cell_id'  # obs index is the cell barcode; standardize for merging
        # When the combined AnnData was built with anndata.concat(..., index_unique=...),
        # a per-sample suffix (e.g. '_0', '_1') was appended to every barcode to keep
        # obs_names unique. The zarr-derived Xenium barcodes (encode_int_to_cell_id) have
        # no such suffix, so strip a trailing '_<digits>' here or every label lookup misses.
        df_h5ad.index = df_h5ad.index.str.replace(r'_\d+$', '', regex=True)
        # drop a redundant cell_id column so it doesn't clash with the
        # (now cell_id-named) index when written/merged
        if 'cell_id' in df_h5ad.columns:
            df_h5ad = df_h5ad.drop(columns='cell_id')

        if umap is not None:
            umap_sub = umap[mask]
            for i in range(umap_sub.shape[1]):
                df_h5ad[f'X_umap_{i}'] = umap_sub[:, i]

        obs_dfs.setdefault(tissue_id, []).append(df_h5ad)
        tissues_with_anndata.add(tissue_id)
        logger.info(f"Split sample '{sample_id}' -> {tissue_id}: {df_h5ad.shape[0]} cells")


def main():
    parser = argparse.ArgumentParser(description="Spatial Transcriptomics Data Prep CLI", formatter_class=argparse.RawTextHelpFormatter )
    parser.add_argument("-d", "--dirs", nargs='+', required=False, help="list of directories (or .tar/.tar.gz/.tgz archives) containing xenium run output")
    parser.add_argument("-o", "--output", default='spatial-viz-tmp', help="Output directory path.")
    parser.add_argument("-t", "--tissue-ids", nargs='+', required=False, help="list of tissue IDs (batch IDs)")
    parser.add_argument("-a", "--anndata", required=False, help="path to a single AnnData object (.h5ad) containing all tissues; split into per-tissue objects by the 'sample' obs column and mapped to each --dirs/--tissue_ids input")
    parser.add_argument("-l", "--cell-labels", required=False, help="path to celltypist (or custom) CSV file in format /path/=cell_id")
    parser.add_argument("-g", "--gene-panel", nargs='+', required=False, help="list of paths to gene panel json files")
    parser.add_argument("-i", "--ome-tiff-image", nargs='+', required=False, help="list of paths to custom ome-tiff images")
    parser.add_argument("--skip-tiff-processing", action='store_true', required=False, help="skips the processing of the ome-tiff images.  use if the images have already been processed")
    parser.add_argument("--cell-levels", nargs='+', required=False, help="list of cell level names (ex: aifi_l1 aifi_l2 aifi_l3) must be in --cell-labels")
    parser.add_argument("--manifest", required=False, help="path to an already-processed app-ready directory; regenerates ONLY tissue-set-manifest.json (no data conversion or other writes) and exits")
    parser.add_argument("--description", required=False, default="", help="optional description shown on every tissue card; if omitted, no description is shown")
    parser.add_argument("--test", action='store_true', required=False, help="Run self-tests and exit")

    args = parser.parse_args()

    if args.test:
        # only run the tests
        run_self_tests()
        return

    if args.manifest:
        # only generate a tissue-set-manifest.json for all tissues in the specified dir
        generate_manifest_only(args.manifest, args.description)
        return

    # --dirs is required for an actual conversion run, but not for the --test /
    # --manifest modes handled above, so it is validated here rather than by argparse.
    if not args.dirs:
        parser.error("-d/--dirs is required (unless using --manifest or --test)")

    project_dir = args.output[:-1] if args.output.endswith('/') else args.output # No / at the end!!
    # Resolve -o to an absolute path so the script isn't tied to /home/workspace.
    # Staging/working files live in base_dir; converted, app-ready artifacts
    # (zarrs + manifest) go in base_dir + "_app_ready".
    base_dir = os.path.abspath(project_dir)
    app_ready_dir = f"{base_dir}_app_ready"

    # this is for local runs or pipeline runs
    # A --dirs entry may be a tar archive of a xenium run output; untar it
    # into the staging dir and use the extracted directory in its place.
    resolved_dirs = []
    for d in args.dirs:
        resolved = extract_dir_if_tarred(d, base_dir)
        if resolved is None:
            logger.error(f"Could not resolve --dirs entry to a directory: '{d}'")
            return
        resolved_dirs.append(resolved)
    # Keep args.dirs in sync so input_dir points at the extracted directory
    # rather than the original archive.
    args.dirs = resolved_dirs
    paths = resolved_dirs

    # Path existence checks
    for d in paths:
        if not os.path.isdir(d):
            logger.error(f"Input directory does not exist: '{d}'")
            return

    # --tissue-ids is optional. Generate short random IDs if not provided.
    if not args.tissue_ids:
        # A combined --anndata is split on its 'sample' obs values, which must
        # equal the tissue IDs; random IDs would match nothing and every cell
        # would be silently dropped, so require explicit IDs in that case.
        if args.anndata and len(paths) > 1:
            logger.error(
                "--tissue-ids is required with --anndata for multi-directory runs; "
                "the h5ad 'sample' values must match the tissue IDs."
            )
            return
        args.tissue_ids = [str(uuid_lib.uuid4())[:8] for _ in paths]
        logger.info(f"Generated tissue IDs for --dirs: {args.tissue_ids}")
    elif len(args.tissue_ids) != len(paths):
        logger.error(f"--tissue-ids count ({len(args.tissue_ids)}) does not match --dirs count ({len(paths)}).")
        return

    # The tissue ID is the per-tissue key: it names the output zarr, keys the
    # manifest, and is what an --anndata 'sample' value must match. Duplicates
    # would collide on all three.
    if len(set(args.tissue_ids)) != len(args.tissue_ids):
        logger.error(f"--tissue-ids contains duplicates: {args.tissue_ids}")
        return

    # --anndata and --cell-labels are optional; validate any that were given.
    if args.anndata:
        if not os.path.isfile(args.anndata):
            logger.error(f"AnnData object does not exist: '{args.anndata}'")
            return

    cell_labels_path = None
    if args.cell_labels:
        cell_labels_path = args.cell_labels.split('=', 1)[0] if '=' in args.cell_labels else args.cell_labels
        if not os.path.isfile(cell_labels_path):
            logger.error(f"Cell labels file does not exist: '{cell_labels_path}'")
            return

    # --gene-panel is optional: fall back to the gene_panel.json inside each
    # extracted directory when not provided.
    if args.gene_panel:
        for gp_file in args.gene_panel:
            if not os.path.isfile(gp_file):
                logger.error(f"Gene panel file does not exist: '{gp_file}'")
                return
    else:
        args.gene_panel = [
            os.path.join(d, "gene_panel.json")
            for d in paths if os.path.isfile(os.path.join(d, "gene_panel.json"))
        ]
        if args.gene_panel:
            logger.info(f"Using gene_panel.json found in --dirs: {args.gene_panel}")

    if args.ome_tiff_image:
        for tiff_file in args.ome_tiff_image:
            if not os.path.isfile(tiff_file):
                logger.error(f"OME-TIFF image file does not exist: '{tiff_file}'")
                return

    # tissue IDs whose annotations came from the --anndata object
    tissues_with_anndata = set()

    # { 'TIS-1': [df_from_anndata, df_from_csv], 'TIS-2': [...] }
    obs_dfs = {}

    # The AnnData object (--anndata) is loaded once and split into per-tissue
    # obs by its 'sample' column (sample id == tissue ID). Any --cell-labels CSV
    # is merged in alongside these splits in the loop/merge below.
    if args.anndata:
        split_anndata_by_sample(args.anndata, args.tissue_ids, obs_dfs, tissues_with_anndata)

    # Per-tissue supporting files: the --cell-labels CSV and the gene panels.
    # Each is mapped back to its tissue by name (or by position within its list).
    supporting_files = (
        ([cell_labels_path] if cell_labels_path else [])
        + (args.gene_panel or [])
    )
    for path in supporting_files:
        file = path.split('/')[-1]
        try:
            tis = get_tissue_id_for_path(
                path=path,
                tissue_ids=args.tissue_ids,
                cell_labels_paths=[cell_labels_path] if cell_labels_path else [],
                gene_panel_paths=args.gene_panel or []
            )
        except Exception as e:
            logger.error(f"Failed to map file '{path}' to a tissue ID: {e}")
            continue

        if tis not in obs_dfs:
            obs_dfs[tis] = []

        if file == 'gene_panel.csv':
            # Skip this specific file
            pass

        elif file.endswith('.csv'):
            print(f"----- Reading {file} -----")
            try:
                df_csv = pd.read_csv(path)

                # We need to align these on cell_id. If cell_id is a column, make it the index.
                if 'cell_id' in df_csv.columns:
                    df_csv = df_csv.set_index('cell_id')

                cols = [c for c in df_csv.columns if c != 'cell_id']
                if cols:
                    df_csv = df_csv[cols].copy()
                    df_csv.index.name = 'cell_id'
                    obs_dfs[tissue_id].append(df_csv)
            except Exception as e:
                logger.error(f"Failed to read custom labels CSV file '{path}': {e}")


    # merge and save
    for tissue_id, dfs_list in obs_dfs.items():
        if not dfs_list:
            continue # Skip if no dataframes were found for this UUID

        try:
            merged_df = dfs_list[0]

            for df in dfs_list[1:]:
                # only bring in columns we don't already have, so shared
                # names (e.g. predicted_labels/conf_score present in both
                # the AnnData obs and the celltypist CSV) don't collide
                new_cols = [c for c in df.columns if c not in merged_df.columns]
                if new_cols:
                    merged_df = merged_df.join(df[new_cols], how='outer')

            # surface the celltypist predictions under a clear label in the app
            if 'predicted_labels' in merged_df.columns:
                merged_df = merged_df.rename(columns={'predicted_labels': 'CellTypist_labels'})

            out_dir = os.path.join(base_dir, tissue_id)

            os.makedirs(out_dir, exist_ok=True)

            csv_out = os.path.join(out_dir, 'custom_labels.csv')

            merged_df.to_csv(csv_out)
            print(f"Saved merged labels for {tissue_id} to {csv_out}")
        except Exception as e:
            logger.error(f"Failed to merge observations and save labels for {tissue_id}: {e}")


    base_config = {
        "output_dir": app_ready_dir,
        "threads": 8,
        "tissues": [ ]
    }
    
    
    for tis_idx, (tis, input_dir) in enumerate(zip(args.tissue_ids, paths)):
        # --ome-tiff-image is a list aligned by position with the tissues; pick
        # this tissue's image (a single path), not the whole list, so it can be
        # consumed directly downstream.
        tissue_ome_tiff = None
        if args.ome_tiff_image and tis_idx < len(args.ome_tiff_image):
            tissue_ome_tiff = args.ome_tiff_image[tis_idx]
        base_config['tissues'].append(
            {
                "tissue_id": tis,
                "majorLabel": tis,
                "tissueType": None, # added later
                "chemistry": "Xenium",
                "description": args.description,
                "input_dir": input_dir,
                "labels": os.path.join(base_dir, tis, "custom_labels.csv") + "=cell_id",
                "cell_levels": args.cell_levels,
                "ome_tiff_image": tissue_ome_tiff
            }
        )
    
    
    
    os.makedirs(base_config['output_dir'], exist_ok=True)

    # Check if we will need bioformats2raw
    needs_bioformats = False
    if not args.skip_tiff_processing:
        if args.ome_tiff_image:
            needs_bioformats = True
        else:
            for tissue in base_config.get('tissues', []):
                input_dir = tissue.get("input_dir")
                if input_dir and os.path.exists(input_dir):
                    matches = glob.glob(os.path.join(input_dir, "**", "morphology.ome.tif"), recursive=True)
                    if matches:
                        needs_bioformats = True
                        break

    if needs_bioformats:
        bash_script = """
        bioformats2raw --help >/dev/null
        """
        try:
            subprocess.run(bash_script, shell=True, check=True, executable='/bin/bash')
        except subprocess.CalledProcessError:
            logger.error("Need to install bioformats2raw. Run `$ conda install -c ome bioformats2raw`")
            return

    output_dir = base_config["output_dir"]
    os.makedirs(output_dir, exist_ok=True)
    threads = base_config["threads"]
    tissues = base_config["tissues"]

    if not tissues:
        logger.warning("No tissues found to process.")
        return

    logger.info(f"=== Starting Data Prep Pipeline for {len(tissues)} tissue(s) ===")
    # download_interaction_data(output_dir)

    tissue_set_metadata = {}

    def find_file(base, pattern):
        if not base or not os.path.exists(base):
            return None
        matches = glob.glob(os.path.join(base, "**", pattern), recursive=True)
        return matches[0] if matches else None

    # --- GLOBAL CLEANUP ---
    # Optional: Delete old _bioformats.zarr folders or .ome.tif files left in the output dir
    # from previous script iterations to save drive space
    for old_file in glob.glob(os.path.join(output_dir, "*_bioformats.zarr")) + glob.glob(os.path.join(output_dir, "*.ome.tif")):
        logger.info(f"Cleaning up legacy output artifact: {old_file}")
        if os.path.isdir(old_file):
            shutil.rmtree(old_file)
        else:
            os.remove(old_file)

    for tissue in tissues:
        tissue_id = tissue.get("tissue_id")
        if not tissue_id:
            logger.error("Tissue configuration missing 'tissue_id'. Skipping.")
            continue
            
        logger.info(f"--- Processing Tissue: {tissue_id} ---")
        
        input_dir = tissue.get("input_dir")

        cells_zarr = tissue.get("cells_zarr") or find_file(input_dir, "cells.zarr.zip")
        transcripts_pq = tissue.get("transcripts_parquet") or find_file(input_dir, "transcripts.parquet")
        transcripts_zarr = tissue.get("transcripts_zarr_zip") or find_file(input_dir, "transcripts.zarr.zip")
        # Prefer an explicit --ome-tiff-image (stored per tissue as "ome_tiff_image";
        # "ome_tiff" kept as a legacy alias). Otherwise auto-discover under
        # morphology_focus/: try the pre-v4 multi-file "*0000*" name first, then
        # fall back to the XOA v4+ single-file "morphology_focus.ome.tif".
        ome_tiff = (
            tissue.get("ome_tiff_image")
            or tissue.get("ome_tiff")
            or find_file(os.path.join(input_dir, 'morphology_focus/'), "*0000*.ome.tif*")
            or find_file(os.path.join(input_dir, 'morphology_focus/'), "*.ome.tif*")
        )
        gene_panel = tissue.get("gene_panel") or find_file(input_dir, "gene_panel.json")

        # Prefer the merged custom_labels.csv (--anndata obs + celltypist
        # labels) built above. Only fall back to the raw --cell-labels file if
        # that merged file wasn't produced, otherwise the full AnnData obs
        # columns would be lost.
        custom_labels = tissue.get("labels")
        custom_labels_path = custom_labels.split('=', 1)[0] if custom_labels else None
        if custom_labels_path and os.path.exists(custom_labels_path):
            labels_arg = custom_labels
        elif args.cell_labels:
            labels_arg = args.cell_labels
        else:
            labels_arg = custom_labels
        cell_levels = tissue.get("cell_levels")

        # Did this tissue get obs from the --anndata object? If not,
        # generate_cell_info_zarr builds the cells AnnData from
        # cell_feature_matrix. On reruns where files were already processed, the
        # merged labels CSV carries the AnnData UMAP columns (X_umap_*), which is
        # a reliable "AnnData was present" signal even though the obs-merge loop
        # above was skipped.
        anndata_present = tissue_id in tissues_with_anndata
        if not anndata_present and custom_labels_path and os.path.exists(custom_labels_path):
            try:
                header_cols = pd.read_csv(custom_labels_path, nrows=0).columns
                anndata_present = any(str(c).startswith('X_umap_') for c in header_cols)
            except Exception as e:
                logger.debug(
                    "Could not inspect custom labels header at %s for X_umap_ columns; "
                    "continuing without header-based AnnData detection: %s",
                    custom_labels_path,
                    e,
                )

        # process image first to create the master directory
        master_zarr_dir = os.path.join(output_dir, f"{tissue_id}-spatial-viz.zarr")
        
        if ome_tiff and not args.skip_tiff_processing:
            logger.info(f'>>> Converting {ome_tiff} <<< ')
            if ome_tiff.endswith('morphology_focus_0000.ome.tif'):
                logger.info('>>>>>>>>>> RUNNING XOA LEGACY CODE (BEFORE v4)')
                morphology_dir = os.path.dirname(ome_tiff)
                zarr_out = process_image_and_metadata_xoa_3(tissue_id, morphology_dir, output_dir)

            else:
                logger.info('>>>>>>>>>> RUNNING CODE FOR XOA v4+')
                # Custom images supplied via --ome-tiff-image (stored per tissue
                # under "ome_tiff_image") bypass omeconvert.py and go straight to
                # bioformats2raw; auto-discovered morphology images still convert.
                skip_omeconvert = bool(tissue.get("ome_tiff_image"))
                zarr_out = process_image_and_metadata_xoa_4_plus(tissue_id, ome_tiff, output_dir, skip_omeconvert=skip_omeconvert)
                finalize_zarr_metadata_and_thumbnail(os.path.join(output_dir, zarr_out))
        else:
            # Failsafe: if there is no image, create the directory so cells/transcripts don't crash
            if args.skip_tiff_processing:
                logger.info(f"[{tissue_id}] Skipping TIFF processing (--skip-tiff-processing).")
            else:
                logger.warning(
                    f"[{tissue_id}] No OME-TIFF image found (no --ome-tiff-image and nothing "
                    f"matching under {os.path.join(input_dir, 'morphology_focus/')}); "
                    f"skipping image conversion."
                )
            os.makedirs(master_zarr_dir, exist_ok=True)

        n_cells = 0

        # cells and transcripts inside the new master directory
        print(f"cells_zarr: {cells_zarr}")
        print(f"transcripts_pq: {transcripts_pq}")
        print(f"transcripts_zarr: {transcripts_zarr}")
        print(f"master_zarr_dir: {master_zarr_dir}")

        if cells_zarr:
            n_cells = generate_cell_info_zarr(
                tissue_id, cells_zarr, master_zarr_dir, labels_arg, cell_levels,
                input_dir=input_dir, anndata_present=anndata_present
            )
        else:
            logger.warning(f"[{tissue_id}] No cells.zarr.zip found under {input_dir}; skipping cell generation.")

        if transcripts_pq:
            reformat_and_update_transcripts(tissue_id, transcripts_pq, transcripts_zarr, master_zarr_dir, threads)
        else:
            logger.warning(f"[{tissue_id}] No transcripts.parquet found under {input_dir}; skipping transcripts.")

        # configs in master zarr
        species = "Unknown"
        tissue_type = tissue.get("tissueType", "Unknown Type")
        
        if gene_panel and os.path.exists(gene_panel):
            # Target is directly inside the `.ome.zarr` directory
            target_gene_panel = os.path.join(master_zarr_dir, "gene_panel.json")
            shutil.copy2(gene_panel, target_gene_panel)
            try:
                with open(target_gene_panel, 'r') as f:
                    gp_data = json.load(f)
                    panel_info = gp_data.get("payload", {}).get("panel", {})
                    species = panel_info.get("species", "Unknown")
                    if "tissue" in panel_info:
                        tissue_type = panel_info["tissue"]
            except Exception as e:
                logger.warning(f"[{tissue_id}] Failed to parse species from {gene_panel}: {e}")

        formatted_n_cells = format_cell_count(n_cells)
        tissue_set_metadata[tissue_id] = {
            "majorLabel": tissue.get("majorLabel", tissue.get("tissueID", "Unknown Tissue")),
            "description": tissue.get("description", ""),
            "nCells": formatted_n_cells,
            "filterableMetadata": {
                "tissueType": tissue_type,
                "platform": tissue.get("chemistry", "Unknown Platform"),
                "species": species
            },
            "channels": read_channels_from_zarr(master_zarr_dir),
        }
            
    tissue_set_path = os.path.join(output_dir, "tissue-set-manifest.json")
    with open(tissue_set_path, "w") as ts_file:
        json.dump(tissue_set_metadata, ts_file, indent=4)
        
    logger.info(f"Generated map file: {tissue_set_path}")
    logger.info("=== Pipeline Completed ===")

if __name__ == "__main__":
    assert decode_cell_id_to_int('ffkpbaba-1') == 1437536272, '''
    decode_cell_id_to_int() has changed and fails test. 
    See https://www.10xgenomics.com/support/software/xenium-onboard-analysis/latest/advanced/xoa-output-zarr#cellID
    '''
    assert encode_int_to_cell_id(1437536272, 1) == 'ffkpbaba-1', '''
    encode_int_to_cell_id() has changed and fails test. 
    See https://www.10xgenomics.com/support/software/xenium-onboard-analysis/latest/advanced/xoa-output-zarr#cellID
    '''
    main()
