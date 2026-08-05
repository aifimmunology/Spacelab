#!/usr/bin/env python3
"""
Spatial Transcriptomics (Xenium) data-prep CLI.

Everything the conversion needs is declared in a single JSON config file rather
than in CLI flags. Two steps:

  1. Generate a starting config by scanning a directory of per-tissue Xenium
     output directories:

         python prep_xenium_data.py -d data_directory/ --generate-config

     which writes `data_directory/xenium-config.json`. Users then hand-edit it to
     add anything that can't be auto-discovered (extra images, AnnData, CSV
     labels, hierarchical categories, ...).

  2. Convert:

         python prep_xenium_data.py --config xenium-config.json

Reruns:
    --skip-tiff-processing   re-run everything except image -> OME-Zarr conversion
    --manifest               regenerate ONLY tissue-set-manifest.json from the
                             already-processed outputPath, no data conversion

All paths inside a tissue's config are relative to that tissue's `rootPath`
(absolute paths are honoured as-is; a multi-tissue AnnData path is always taken
as absolute). Every path in the config is checked up front and the whole run
aborts with the complete list of missing paths before any long-running work
starts.
"""

import argparse
import glob
import json
import logging
import os
import shutil
import subprocess
import sys
import uuid as uuid_lib
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed

import imagecodecs
import numcodecs
import numpy as np
import pandas as pd
import scanpy as sc
import scipy.sparse
import tifffile
import zarr
from PIL import Image

# Configure robust logging
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S"
)
logger = logging.getLogger(__name__)

# Fixes compatibility between NumPy 2.0+ and older zarr/anndata versions
if not hasattr(np, 'product'):
    np.product = np.prod


DEFAULT_CONFIG_NAME = "xenium-config.json"
DEFAULT_OUTPUT_DIRNAME = "spatial-data-app-ready"
TISSUE_INFO_NAME = "tissue_info.json"
MANIFEST_NAME = "tissue-set-manifest.json"

# Channel display names for the classic pre-v4 morphology_focus_000N.ome.tif set,
# used only when the files' own OME-XML doesn't name them.
LEGACY_MORPHOLOGY_CHANNEL_DEFAULTS = [
    "Dapi",
    "ATP1A1/CD45/E-Cadherin",
    "18S",
    "alphaSMA/Vimentin",
]

DEFAULT_HEX_COLORS = ["001AFF", "00FF00", "FF00FF", "FFFF00", "00FFFF", "FF0000"]


class TissueConversionError(Exception):
    """
    A tissue cannot be converted correctly and must not be written as if it had
    been. Raised for conditions that only become detectable once the data is in
    hand (so up-front validation can't catch them) but that would otherwise
    produce a silently wrong output.
    """


# ---------------------------------------------------------------------------
# small utilities
# ---------------------------------------------------------------------------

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


def strip_concat_suffix(index: pd.Index) -> pd.Index:
    """
    Drop the per-sample suffix anndata.concat(..., index_unique=...) appends to
    every barcode (e.g. 'aaabbbcc-1_3'). Zarr-derived Xenium barcodes carry no
    such suffix, so without this every label lookup misses.
    """
    return pd.Index(index.astype(str)).str.replace(r'_\d+$', '', regex=True)


def build_celltype_hierarchy(obs: pd.DataFrame, level_cols: list[str]) -> dict:
    """
    Build {parent_label: {child_level: [child_labels]}} for one grouping of
    hierarchical annotation columns. `level_cols[0]` is always the parent level.
    """
    missing = [c for c in level_cols if c not in obs.columns]
    if missing:
        raise ValueError(f"Hierarchical columns missing from obs: {missing}")

    hierarchy = {}
    for parent in pd.unique(obs[level_cols[0]]):
        if parent is None or (not isinstance(parent, str) and pd.isna(parent)):
            continue
        parent = str(parent)
        hierarchy[parent] = {}
        sub_obs = obs[obs[level_cols[0]].astype(str) == parent]

        for level in level_cols[1:]:
            labels = [
                str(l) for l in pd.unique(sub_obs[level])
                if l is not None and not (not isinstance(l, str) and pd.isna(l))
            ]
            for l in labels:
                for other_parent in hierarchy:
                    if other_parent == parent:
                        continue
                    if level in hierarchy[other_parent] and l in hierarchy[other_parent][level]:
                        raise ValueError(
                            f"Collision: '{l}' in {level} appears under multiple parents"
                        )
            hierarchy[parent][level] = labels

    return hierarchy


def build_hierarchies(obs: pd.DataFrame, groupings: list[list[str]]) -> list[dict]:
    """
    Build every hierarchical grouping declared in the config. A grouping that
    can't be built (missing columns, label collision) is logged and skipped
    rather than failing the whole tissue.
    """
    out = []
    for levels in groupings or []:
        if not levels or len(levels) < 2:
            logger.warning(f"Ignoring hierarchical grouping with fewer than 2 levels: {levels}")
            continue
        try:
            out.append({'levels': list(levels), 'keys': build_celltype_hierarchy(obs, list(levels))})
        except Exception as e:
            logger.error(f"Failed to build celltype hierarchy for {levels}: {e}")
    return out


# ---------------------------------------------------------------------------
# config generation
# ---------------------------------------------------------------------------

def read_ome_channel_names(path: str) -> list[str]:
    """
    Real per-channel display names from a file's OME-XML. Channels without a
    `Name` are skipped (their auto-generated `ID`, e.g. 'Channel:0:1', is no
    better than the name we would derive from the config key), so a file with no
    named channels yields [].
    """
    names = []
    try:
        with tifffile.TiffFile(path) as tif:
            xml = tif.ome_metadata
        if xml:
            root = ET.fromstring(xml)
            ns = {'ome': 'http://www.openmicroscopy.org/Schemas/OME/2016-06'}
            for ch in root.findall('.//ome:Channel', ns):
                name = ch.attrib.get('Name')
                if name:
                    names.append(name)
    except Exception as e:
        logger.debug(f"Could not read channel names from {path}: {e}")
        return []
    return names


def _n_channels_in_tiff(path: str) -> int:
    """Number of channels (samples included) in the full-resolution series."""
    try:
        with tifffile.TiffFile(path, is_ome=False) as tif:
            s = tif.series[0]
            if len(s.shape) <= 2:
                return 1
            spp = tif.pages[0].samplesperpixel or 1
            if spp > 1:
                return int(spp)
            return int(np.prod(s.shape[:-2]))
    except Exception as e:
        logger.debug(f"Could not determine channel count for {path}: {e}")
        return 1


def scan_tissue_dir(tissue_dir: str, tissue_id: str) -> dict:
    """
    Build one tissue config entry by scanning a Xenium output directory.

    Auto-populated: the morphology_focus images, cells.zarr.zip,
    transcripts.zarr.zip, transcripts.parquet, gene_panel.json and rootPath.
    Everything else (AnnData, CSV labels, extra images, alignment matrices) is
    emitted as null for the user to fill in.
    """
    root_path = os.path.abspath(tissue_dir) + os.sep

    def rel_if_exists(rel: str) -> str | None:
        return rel if os.path.exists(os.path.join(tissue_dir, rel)) else None

    images: dict[str, dict] = {}
    morph_dir = os.path.join(tissue_dir, "morphology_focus")

    legacy_files = sorted(glob.glob(os.path.join(morph_dir, "morphology_focus_0*.ome.tif")))
    if legacy_files:
        # pre-v4: one single-channel file per stain, names carried in the shared OME-XML
        xml_names = read_ome_channel_names(legacy_files[0])
        for idx, path in enumerate(legacy_files):
            if idx < len(xml_names):
                name = xml_names[idx]
            elif idx < len(LEGACY_MORPHOLOGY_CHANNEL_DEFAULTS):
                name = LEGACY_MORPHOLOGY_CHANNEL_DEFAULTS[idx]
            else:
                name = f"Channel {idx}"
            images[name] = {
                "path": os.path.relpath(path, tissue_dir),
                "alignmentMatrix": None,
                "legacyXeniumTif": True,
            }
    else:
        # v4+: a single multi-channel morphology_focus.ome.tif
        v4_file = os.path.join(morph_dir, "morphology_focus.ome.tif")
        if os.path.exists(v4_file):
            xml_names = read_ome_channel_names(v4_file)
            key = xml_names[0] if len(xml_names) == 1 else "morphology_focus"
            images[key] = {
                "path": os.path.relpath(v4_file, tissue_dir),
                "alignmentMatrix": None,
                "legacyXeniumTif": False,
            }

    cells_seg = rel_if_exists("cells.zarr.zip")
    transcripts_density = rel_if_exists("transcripts.zarr.zip")
    transcripts_positions = rel_if_exists("transcripts.parquet")

    return {
        "platform": "Xenium",
        "majorLabel": tissue_id,
        "description": tissue_id,
        "data": {
            "rootPath": root_path,
            "genePanel": rel_if_exists("gene_panel.json"),
            "image": images or None,
            "cells": {
                "segmentations": cells_seg,
                "anndata": None,
                "csvLabels": None,
            },
            "transcripts": {
                "density": {"path": transcripts_density} if transcripts_density else None,
                "positions": {"path": transcripts_positions} if transcripts_positions else None,
            },
            "analysis": {},
        },
    }


def generate_config(data_dir: str, config_path: str | None = None) -> str | None:
    """
    Scan `data_dir` for per-tissue subdirectories and write a config file at the
    root of the data.

    Returns the config path on success, and also when the user deliberately
    declines to overwrite an existing config (nothing went wrong, so the caller
    should not treat that as a failure). Returns None only on an actual error.
    """
    if not os.path.isdir(data_dir):
        logger.error(f"Data directory does not exist: '{data_dir}'")
        return None

    config_path = config_path or os.path.join(data_dir, DEFAULT_CONFIG_NAME)

    if os.path.exists(config_path):
        prompt = f"{config_path} already exists. Do you want to overwrite it? [Y/n] "
        try:
            answer = input(prompt).strip()
        except EOFError:
            # Non-interactive (container, cron, CI): refuse rather than silently
            # discarding a config the user may have spent time editing.
            logger.error(
                f"{config_path} already exists and there is no terminal to confirm overwriting it. "
                f"Delete it, or pass --config <path> to write the new config elsewhere."
            )
            return None
        if answer and answer.lower() not in ('y', 'yes'):
            # a deliberate "no" is not a failure
            logger.info("Leaving the existing config untouched.")
            return config_path

    tissue_dirs = sorted(
        os.path.join(data_dir, d) for d in os.listdir(data_dir)
        if os.path.isdir(os.path.join(data_dir, d))
    )
    # don't treat a previously generated output directory as an input tissue
    tissue_dirs = [
        d for d in tissue_dirs
        if os.path.basename(d) != DEFAULT_OUTPUT_DIRNAME and not d.endswith('.zarr')
    ]
    if not tissue_dirs:
        logger.error(f"No tissue subdirectories found in '{data_dir}'.")
        return None

    tissues = {}
    for d in tissue_dirs:
        tissue_id = os.path.basename(os.path.normpath(d))
        tissues[tissue_id] = scan_tissue_dir(d, tissue_id)
        logger.info(f"Scanned tissue '{tissue_id}' ({d})")

    config = {
        "outputPath": os.path.join(os.path.abspath(data_dir), DEFAULT_OUTPUT_DIRNAME) + os.sep,
        "tissues": tissues,
    }

    with open(config_path, 'w') as f:
        json.dump(config, f, indent=4)

    logger.info(f"Wrote config for {len(tissues)} tissue(s): {config_path}")
    logger.info("Edit it to add AnnData, CSV labels, extra images or alignment matrices before converting.")
    return config_path


# ---------------------------------------------------------------------------
# config loading + validation
# ---------------------------------------------------------------------------

def resolve_path(root_path: str, path: str) -> str:
    """
    Resolve a config path against the tissue's rootPath. Absolute paths are
    returned unchanged.
    """
    if os.path.isabs(path):
        return path
    return os.path.join(root_path, path)


def _image_entries(tissue_cfg: dict) -> list[tuple[str, dict]]:
    """Ordered (channel_name, image_cfg) pairs for a tissue, skipping nulls."""
    images = (tissue_cfg.get("data") or {}).get("image") or {}
    return [(name, cfg) for name, cfg in images.items() if cfg]


def validate_config(config: dict) -> tuple[list[str], list[str]]:
    """
    Validate the whole config before any conversion runs.

    Returns (missing_paths, errors). Every problem is collected — validation
    never stops at the first failure — so one run reports everything the user
    needs to fix. Optional sections may be null (skipped), but a path that IS
    provided is always required to exist.
    """
    missing: list[str] = []
    errors: list[str] = []

    if not isinstance(config, dict):
        return missing, ["Config root must be a JSON object."]

    if not config.get("outputPath"):
        errors.append("Config is missing 'outputPath'.")

    tissues = config.get("tissues")
    if not isinstance(tissues, dict) or not tissues:
        errors.append("Config is missing a non-empty 'tissues' object.")
        return missing, errors

    def check(path: str | None, root: str, label: str):
        """Record a path that was provided but doesn't exist."""
        if not path:
            return
        full = resolve_path(root, path)
        if not os.path.exists(full):
            missing.append(f"{label}: {full}")

    for tissue_id, tissue_cfg in tissues.items():
        if not isinstance(tissue_cfg, dict):
            errors.append(f"[{tissue_id}] tissue entry must be an object.")
            continue

        data = tissue_cfg.get("data")
        if not isinstance(data, dict):
            errors.append(f"[{tissue_id}] missing 'data' object.")
            continue

        root = data.get("rootPath")
        if not root:
            errors.append(f"[{tissue_id}] missing 'data.rootPath'.")
            continue
        if not os.path.isdir(root):
            missing.append(f"[{tissue_id}] rootPath: {root}")

        if not tissue_cfg.get("platform"):
            errors.append(f"[{tissue_id}] missing 'platform'.")

        check(data.get("genePanel"), root, f"[{tissue_id}] genePanel")

        # ---- images ----
        for ch_name, img in _image_entries(tissue_cfg):
            if not isinstance(img, dict) or not img.get("path"):
                errors.append(f"[{tissue_id}] image '{ch_name}' has no 'path'.")
                continue
            check(img.get("path"), root, f"[{tissue_id}] image '{ch_name}'")
            check(img.get("alignmentMatrix"), root, f"[{tissue_id}] image '{ch_name}' alignmentMatrix")
            if not isinstance(img.get("legacyXeniumTif"), bool):
                errors.append(
                    f"[{tissue_id}] image '{ch_name}' needs a boolean 'legacyXeniumTif'."
                )

        # ---- cells ----
        cells = data.get("cells") or {}
        if not isinstance(cells, dict):
            errors.append(f"[{tissue_id}] 'cells' must be an object.")
            cells = {}

        seg = cells.get("segmentations")
        if not seg:
            errors.append(f"[{tissue_id}] missing 'cells.segmentations'.")
        else:
            check(seg, root, f"[{tissue_id}] cells.segmentations")

        ann = cells.get("anndata")
        if ann:
            if not isinstance(ann, dict) or not ann.get("path"):
                errors.append(f"[{tissue_id}] cells.anndata needs a 'path'.")
            else:
                is_multi = bool(ann.get("isMultiTissue"))
                # a multi-tissue AnnData lives outside the per-tissue data dir,
                # so its path is always taken as absolute
                ann_full = ann["path"] if is_multi else resolve_path(root, ann["path"])
                if not os.path.exists(ann_full):
                    missing.append(f"[{tissue_id}] cells.anndata: {ann_full}")

                obs_to_keep = ann.get("obsToKeep") or []
                if not isinstance(obs_to_keep, list):
                    errors.append(f"[{tissue_id}] cells.anndata.obsToKeep must be a list.")
                    obs_to_keep = []

                if is_multi:
                    split_col = ann.get("splitObsColumn")
                    if not split_col:
                        errors.append(
                            f"[{tissue_id}] cells.anndata has isMultiTissue=true but no 'splitObsColumn'."
                        )
                    elif split_col not in obs_to_keep:
                        errors.append(
                            f"[{tissue_id}] cells.anndata.splitObsColumn '{split_col}' "
                            f"must also be listed in obsToKeep."
                        )
                    if not ann.get("splitKey"):
                        errors.append(
                            f"[{tissue_id}] cells.anndata has isMultiTissue=true but no 'splitKey'."
                        )

                for grouping in ann.get("hierarchicalCategories") or []:
                    bad = [c for c in grouping if c not in obs_to_keep]
                    if bad:
                        errors.append(
                            f"[{tissue_id}] cells.anndata.hierarchicalCategories columns "
                            f"{bad} are not in obsToKeep."
                        )

        csv_labels = cells.get("csvLabels") or {}
        if csv_labels and not isinstance(csv_labels, dict):
            errors.append(f"[{tissue_id}] cells.csvLabels must be an object keyed by label name.")
            csv_labels = {}
        for label_name, lab in csv_labels.items():
            if not lab:
                continue
            if not isinstance(lab, dict) or not lab.get("path"):
                errors.append(f"[{tissue_id}] csvLabels '{label_name}' needs a 'path'.")
                continue
            check(lab["path"], root, f"[{tissue_id}] csvLabels '{label_name}'")
            if not lab.get("cellIdColumn"):
                errors.append(f"[{tissue_id}] csvLabels '{label_name}' needs 'cellIdColumn'.")
            label_columns = lab.get("labelColumns") or []
            if not label_columns:
                errors.append(f"[{tissue_id}] csvLabels '{label_name}' needs at least one 'labelColumns' entry.")
            for grouping in lab.get("hierarchicalCategories") or []:
                bad = [c for c in grouping if c not in label_columns]
                if bad:
                    errors.append(
                        f"[{tissue_id}] csvLabels '{label_name}' hierarchicalCategories columns "
                        f"{bad} are not in labelColumns."
                    )
            # columns actually present in the CSV (only checkable if it exists)
            csv_full = resolve_path(root, lab["path"])
            if os.path.exists(csv_full):
                try:
                    header = list(pd.read_csv(csv_full, nrows=0).columns)
                except Exception as e:
                    errors.append(f"[{tissue_id}] csvLabels '{label_name}' unreadable: {e}")
                    continue
                needed = ([lab["cellIdColumn"]] if lab.get("cellIdColumn") else []) + list(label_columns)
                bad = [c for c in needed if c not in header]
                if bad:
                    errors.append(
                        f"[{tissue_id}] csvLabels '{label_name}' is missing columns {bad} "
                        f"(available: {header})."
                    )

        # ---- transcripts ----
        transcripts = data.get("transcripts") or {}
        if not isinstance(transcripts, dict):
            errors.append(f"[{tissue_id}] 'transcripts' must be an object.")
            transcripts = {}
        for key in ("density", "positions"):
            entry = transcripts.get(key)
            if not entry:
                continue
            if not isinstance(entry, dict) or not entry.get("path"):
                errors.append(f"[{tissue_id}] transcripts.{key} needs a 'path'.")
                continue
            check(entry["path"], root, f"[{tissue_id}] transcripts.{key}")

    return missing, errors


def load_config(config_path: str, validate_paths: bool = True) -> dict | None:
    """
    Read and validate a config file. Returns None when it can't be used.

    `validate_paths=False` skips the input-data checks, for --manifest: it reads
    nothing but the already-processed outputPath, so raw inputs having since moved
    is no reason to refuse.
    """
    if not os.path.isfile(config_path):
        logger.error(f"Config file does not exist: '{config_path}'")
        return None
    try:
        with open(config_path) as f:
            config = json.load(f)
    except Exception as e:
        logger.error(f"Failed to parse config '{config_path}': {e}")
        return None

    if not validate_paths:
        if not isinstance(config, dict) or not config.get("outputPath") or not config.get("tissues"):
            logger.error(f"Config '{config_path}' needs both 'outputPath' and 'tissues'.")
            return None
        if not isinstance(config["tissues"], dict):
            logger.error(f"Config '{config_path}': 'tissues' must be an object keyed by tissue id.")
            return None
        bad = [t for t, cfg in config["tissues"].items() if not isinstance(cfg, dict)]
        if bad:
            logger.error(f"Config '{config_path}': tissue entries {bad} must be objects.")
            return None
        return config

    missing, errors = validate_config(config)

    if missing:
        logger.error(f"{len(missing)} path(s) in the config do not exist:")
        for m in missing:
            logger.error(f"  MISSING  {m}")
    if errors:
        logger.error(f"{len(errors)} config problem(s):")
        for e in errors:
            logger.error(f"  ERROR    {e}")

    if missing or errors:
        logger.error("Aborting before any processing. Fix the config and re-run.")
        return None

    logger.info(f"Config '{config_path}' validated: {len(config['tissues'])} tissue(s), all paths exist.")
    return config


# ---------------------------------------------------------------------------
# GeoJSON readers (produce the same in-memory shapes as cells.zarr.zip /
# transcripts.parquet so everything downstream is format-agnostic)
# ---------------------------------------------------------------------------

def _iter_geojson_features(path: str):
    with open(path) as f:
        obj = json.load(f)
    if isinstance(obj, dict) and obj.get("type") == "FeatureCollection":
        return obj.get("features") or []
    if isinstance(obj, list):
        return obj
    if isinstance(obj, dict) and obj.get("type") == "Feature":
        return [obj]
    raise ValueError(f"{path} is not a GeoJSON Feature/FeatureCollection")


def read_polygons_from_geojson(path: str) -> tuple[np.ndarray, list[str]]:
    """
    Read cell-boundary polygons from GeoJSON into the same shape the pre-v4
    cells.zarr.zip `polygon_sets[*].vertices` gives us: a padded
    (n_cells, n_vertices, 2) float array plus the per-cell IDs.

    Polygons with fewer vertices than the maximum are padded by repeating their
    last vertex, matching how Xenium pads its own fixed-size vertex arrays.
    """
    features = _iter_geojson_features(path)
    rings: list[np.ndarray] = []
    cell_ids: list[str] = []

    for i, feat in enumerate(features):
        geom = (feat.get("geometry") or {}) if isinstance(feat, dict) else {}
        gtype = geom.get("type")
        coords = geom.get("coordinates")
        if gtype == "Polygon":
            ring = coords[0] if coords else []
        elif gtype == "MultiPolygon":
            # use the largest ring of the multipolygon
            ring = max((p[0] for p in coords or [] if p), key=len, default=[])
        else:
            continue
        arr = np.asarray(ring, dtype=np.float32)
        if arr.ndim != 2 or arr.shape[0] < 3:
            continue
        arr = arr[:, :2]
        # drop the GeoJSON closing vertex (first == last)
        if arr.shape[0] > 3 and np.allclose(arr[0], arr[-1]):
            arr = arr[:-1]
        rings.append(arr)

        props = feat.get("properties") or {}
        cid = props.get("cell_id", props.get("cellId", props.get("id", feat.get("id"))))
        cell_ids.append(str(cid) if cid is not None else str(i))

    if not rings:
        raise ValueError(f"No usable polygons found in {path}")

    max_v = max(r.shape[0] for r in rings)
    out = np.empty((len(rings), max_v, 2), dtype=np.float32)
    for i, r in enumerate(rings):
        out[i, :r.shape[0]] = r
        if r.shape[0] < max_v:
            out[i, r.shape[0]:] = r[-1]

    return out, cell_ids


def read_transcripts_from_geojson(path: str) -> pd.DataFrame:
    """
    Read transcript points from GeoJSON into the same DataFrame the
    transcripts.parquet path produces: feature_name, x_location, y_location, qv.
    """
    features = _iter_geojson_features(path)
    names, xs, ys, qvs = [], [], [], []

    for feat in features:
        geom = (feat.get("geometry") or {}) if isinstance(feat, dict) else {}
        if geom.get("type") != "Point":
            continue
        coords = geom.get("coordinates") or []
        if len(coords) < 2:
            continue
        props = feat.get("properties") or {}
        name = props.get("feature_name", props.get("gene", props.get("target")))
        if name is None:
            continue
        names.append(str(name))
        xs.append(float(coords[0]))
        ys.append(float(coords[1]))
        qvs.append(float(props.get("qv", 40.0)))

    if not names:
        raise ValueError(f"No usable transcript points found in {path}")

    return pd.DataFrame({
        'feature_name': names,
        'x_location': np.asarray(xs, dtype=np.float32),
        'y_location': np.asarray(ys, dtype=np.float32),
        'qv': np.asarray(qvs, dtype=np.float32),
    })


# ---------------------------------------------------------------------------
# AnnData handling
# ---------------------------------------------------------------------------

def load_anndata_object(path: str) -> sc.AnnData | None:
    logger.info(f"----- Reading AnnData object {path} -----")
    try:
        return sc.read_h5ad(path)
    except Exception as e:
        logger.error(f"Failed to read AnnData object '{path}': {e}")
        return None


def _get_umap(adata: sc.AnnData, umap_key: str | None) -> np.ndarray | None:
    """
    Resolve a config umap pointer like 'obsm/X_umap' (or plain 'X_umap') to an
    (n_obs, n_dims) array. Returns None when absent.
    """
    if not umap_key:
        return None
    key = umap_key.split('/', 1)[1] if umap_key.startswith('obsm/') else umap_key
    if key in adata.obsm:
        return np.asarray(adata.obsm[key])
    logger.warning(f"UMAP '{umap_key}' not found in obsm (available: {list(adata.obsm.keys())}).")
    return None


def extract_tissue_anndata(
    adata: sc.AnnData,
    ann_cfg: dict,
    tissue_id: str,
) -> tuple[pd.DataFrame, np.ndarray | None, sc.AnnData] | None:
    """
    Slice one tissue's cells out of a (possibly multi-tissue) AnnData.

    Returns (obs_df, umap, adata_subset) where obs_df is indexed by bare Xenium
    barcode and holds only the obsToKeep columns (minus the split column, which
    is constant within a tissue and would clutter the app's annotation list).
    Returns None when the tissue has no cells in the object.
    """
    obs_to_keep = list(ann_cfg.get("obsToKeep") or [])
    is_multi = bool(ann_cfg.get("isMultiTissue"))

    if is_multi:
        split_col = ann_cfg.get("splitObsColumn")
        split_key = str(ann_cfg.get("splitKey"))
        if split_col not in adata.obs.columns:
            logger.error(
                f"[{tissue_id}] splitObsColumn '{split_col}' not in AnnData obs "
                f"(available: {list(adata.obs.columns)})."
            )
            return None
        mask = (adata.obs[split_col].astype(str) == split_key).to_numpy()
        if not mask.any():
            logger.error(
                f"[{tissue_id}] splitKey '{split_key}' matched no cells in obs column '{split_col}'."
            )
            return None
        subset = adata[mask]
        logger.info(f"[{tissue_id}] AnnData split on {split_col}=={split_key}: {int(mask.sum())} cells")
    else:
        subset = adata

    obs = subset.obs.copy()

    present = [c for c in obs_to_keep if c in obs.columns]
    dropped = [c for c in obs_to_keep if c not in obs.columns]
    if dropped:
        logger.warning(f"[{tissue_id}] obsToKeep columns not present in AnnData obs: {dropped}")
    if is_multi and ann_cfg.get("splitObsColumn") in present:
        present = [c for c in present if c != ann_cfg["splitObsColumn"]]
    obs = obs[present] if present else obs.iloc[:, :0]

    # Replace missing values with an explicit label so the app renders them.
    # Numeric columns keep numeric dtype — filling them with a string raises on
    # pandas nullable dtypes (Int64/Float64/boolean) and would turn a measurement
    # into a category everywhere else — so their NAs become NaN instead.
    for col in obs.columns:
        dtype = obs[col].dtype
        if isinstance(dtype, pd.CategoricalDtype):
            if 'Unassigned' not in obs[col].cat.categories:
                obs[col] = obs[col].cat.add_categories('Unassigned')
            obs[col] = obs[col].fillna('Unassigned')
        elif pd.api.types.is_numeric_dtype(dtype) or pd.api.types.is_datetime64_any_dtype(dtype):
            # nullable extension dtypes (pd.NA) -> plain float/numpy with NaN
            if isinstance(dtype, pd.api.extensions.ExtensionDtype):
                obs[col] = obs[col].astype('float64')
        else:
            obs[col] = obs[col].astype(object).fillna('Unassigned')

    obs.index = strip_concat_suffix(obs.index)
    obs.index.name = 'cell_id'

    umap = _get_umap(subset, ann_cfg.get("umap"))
    return obs, umap, subset


# ---------------------------------------------------------------------------
# cells
# ---------------------------------------------------------------------------

def read_cell_segmentations(uuid: str, path: str) -> tuple[np.ndarray, list[str], dict]:
    """
    Read cell-boundary polygons and per-cell IDs from a segmentation file.

    cells.zarr.zip is handled exactly as before (both XOA layouts); any other
    file is assumed to be GeoJSON and converted to the identical shapes.
    Returns (boundaries (n_cells, n_vertices, 2), cell_ids, source_attrs).
    """
    if not path.endswith('.zarr.zip') and not path.endswith('.zarr'):
        logger.info(f"[{uuid}] Reading cell segmentations as GeoJSON: {path}")
        boundaries, cell_ids = read_polygons_from_geojson(path)
        return boundaries, cell_ids, {}

    logger.info(f"[{uuid}] Extracting cell boundaries from {path}")
    z_cells = zarr.open(path, mode='r')

    # Cell-boundary polygons live in different places depending on the Xenium
    # Onboard Analysis (XOA) version:
    #   * pre-v4: a `polygon_sets` group whose members expose `.vertices`
    #             shaped (n_cells, n_vertices, 2).
    #   * v4+:    a top-level `polygon_vertices` array shaped
    #             (n_sets, n_cells, 2 * max_vertices) with the x/y pairs
    #             interleaved per row.
    # In both cases the app wants the "Cell boundaries" set (the nucleus
    # expansion), reshaped to (n_cells, n_vertices, 2).
    def _pick_cell_set_index(n_sets):
        display_names = z_cells.attrs.get('polygon_set_display_names')
        if display_names and 'Cell boundaries' in display_names:
            return list(display_names).index('Cell boundaries')
        return 1 if n_sets > 1 else 0

    if hasattr(z_cells, 'polygon_sets') and len(z_cells.polygon_sets) > 0:
        idx = _pick_cell_set_index(len(z_cells.polygon_sets))
        boundaries = z_cells.polygon_sets[idx].vertices[:]
    elif 'polygon_vertices' in z_cells:
        pv = z_cells['polygon_vertices']
        idx = _pick_cell_set_index(pv.shape[0])
        flat = pv[idx]  # (n_cells, 2 * max_vertices), x/y interleaved
        boundaries = flat.reshape(flat.shape[0], flat.shape[1] // 2, 2)
    else:
        raise ValueError(
            f"No cell-boundary polygons found in {path} "
            f"(neither pre-v4 'polygon_sets' group nor v4 'polygon_vertices' array)"
        )

    if 'cell_id' not in z_cells:
        raise ValueError(f"'cell_id' not found in cells zarr {path}")

    zarr_cell_ids = z_cells['cell_id'][:]
    # Normalize to the pre-v4 shape (n_cells, 2) = [encoded_int, dataset_suffix].
    # XOA v4+ stores cell_id as a 1D sequential integer array (1..n); the dataset
    # suffix (the trailing "-N" of the Xenium barcode) is implicitly 1 for a
    # single run.
    if zarr_cell_ids.ndim == 1:
        zarr_cell_ids = np.column_stack([
            zarr_cell_ids.astype(np.int64),
            np.ones(len(zarr_cell_ids), dtype=np.int64),
        ])

    cell_ids = [encode_int_to_cell_id(row[0], row[1]) for row in zarr_cell_ids]
    return boundaries, cell_ids, dict(z_cells.attrs)


def _read_cell_feature_matrix(uuid: str, input_dir: str) -> sc.AnnData | None:
    """
    Load the Xenium run's cell_feature_matrix (10x mtx directory with
    barcodes/features/matrix .gz, or .h5) as a cells x genes AnnData. This is the
    source of the per-cell expression counts when no AnnData is configured.
    """
    cfm_dir = os.path.join(input_dir, "cell_feature_matrix")
    cfm_h5 = os.path.join(input_dir, "cell_feature_matrix.h5")
    try:
        if os.path.isdir(cfm_dir):
            ex = sc.read_10x_mtx(cfm_dir)
        elif os.path.exists(cfm_h5):
            ex = sc.read_10x_h5(cfm_h5)
        else:
            logger.warning(
                f"[{uuid}] No cell_feature_matrix (dir or .h5) under {input_dir}; "
                f"cells zarr will have no expression matrix."
            )
            return None
    except Exception as e:
        logger.error(f"[{uuid}] Failed to read cell_feature_matrix in {input_dir}: {e}")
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


def _expression_for_barcodes(
    uuid: str,
    source: sc.AnnData,
    barcodes: list[str],
    normalize: bool,
) -> tuple[np.ndarray, list[str]]:
    """
    Densify `source`'s expression matrix onto `barcodes` (the surviving zarr
    cells, in zarr order). Cells absent from the matrix are filled with zeros so
    X stays in lockstep with obs and the polygon vertices.
    """
    if normalize and not _looks_normalized_log1p(source.X):
        logger.info(f"[{uuid}] Expression looks like raw counts; running normalize_total + log1p.")
        sc.pp.normalize_total(source)
        sc.pp.log1p(source)

    src_names = strip_concat_suffix(pd.Index(source.obs_names))
    row_of = {bc: r for r, bc in enumerate(src_names)}
    src_rows = np.array([row_of.get(bc, -1) for bc in barcodes])
    matched = src_rows >= 0
    n_missing = int((~matched).sum())
    if n_missing:
        logger.warning(
            f"[{uuid}] {n_missing}/{len(barcodes)} cells missing from the expression "
            f"matrix; filling with zeros."
        )

    X = source.X
    Xs = X.tocsr() if scipy.sparse.issparse(X) else scipy.sparse.csr_matrix(X)
    safe_rows = np.where(matched, src_rows, 0)
    Xd = np.asarray(Xs[safe_rows].todense(), dtype=np.float32)
    if n_missing:
        Xd[~matched] = 0.0

    return Xd, [str(v) for v in source.var_names]


def load_csv_label_frames(
    uuid: str,
    root_path: str,
    csv_labels: dict,
    reserved_columns: list[str] | None = None,
) -> tuple[list[pd.DataFrame], list[str], list[list[str]]]:
    """
    Read every configured CSV label file into a cell_id-indexed frame holding
    only its declared labelColumns.

    A column name already taken — by another label file or by `reserved_columns`
    (the AnnData obs columns) — is prefixed with its label name, so no annotation
    is ever silently overwritten by a later one.

    Returns (frames, ordered_column_names, hierarchical_groupings).
    """
    frames: list[pd.DataFrame] = []
    columns: list[str] = list(reserved_columns or [])
    new_columns: list[str] = []
    groupings: list[list[str]] = []

    for label_name, lab in (csv_labels or {}).items():
        if not lab:
            continue
        path = resolve_path(root_path, lab["path"])
        logger.info(f"[{uuid}] Loading CSV labels '{label_name}' from {path}")
        try:
            df = pd.read_csv(path)
        except Exception as e:
            logger.error(f"[{uuid}] Failed to read CSV labels '{label_name}' ({path}): {e}")
            continue

        id_col = lab["cellIdColumn"]
        label_cols = [c for c in lab.get("labelColumns") or [] if c in df.columns]
        if id_col not in df.columns or not label_cols:
            logger.error(
                f"[{uuid}] CSV labels '{label_name}' missing '{id_col}' or none of its "
                f"labelColumns are present; skipping."
            )
            continue

        df = df[[id_col] + label_cols].copy()
        df[id_col] = df[id_col].astype(str)
        df = df.drop_duplicates(subset=id_col).set_index(id_col)
        df.index = strip_concat_suffix(df.index)
        df.index.name = 'cell_id'

        # a reused column name would silently overwrite an earlier annotation
        # (from another label file, or from the AnnData obs), so namespace it
        renames = {}
        for c in label_cols:
            new = c if c not in columns else f"{label_name}_{c}"
            if new != c:
                logger.warning(
                    f"[{uuid}] CSV labels '{label_name}' column '{c}' collides with an "
                    f"existing annotation; adding it as '{new}'."
                )
            renames[c] = new
        df = df.rename(columns=renames)

        frames.append(df)
        for c in label_cols:
            columns.append(renames[c])
            new_columns.append(renames[c])
        for grouping in lab.get("hierarchicalCategories") or []:
            groupings.append([renames.get(c, c) for c in grouping])

    return frames, new_columns, groupings


def generate_cell_info_zarr(
    uuid: str,
    tissue_id: str,
    tissue_cfg: dict,
    master_zarr_dir: str,
    anndata_bundle: tuple[pd.DataFrame, np.ndarray | None, sc.AnnData] | None,
) -> int:
    """
    Build the `cells` AnnData store inside the master OME-Zarr directory from the
    tissue's segmentations plus whatever annotation sources the config declares.

    Cell order is the segmentation's order. When an AnnData is configured, cells
    absent from it are dropped (it defines the QC-filtered cell set) and X comes
    from it; otherwise every segmented cell is kept and X comes from the run's
    cell_feature_matrix. CSV labels are joined on cell_id, with 'Unassigned'
    filled in for cells a label file doesn't cover.
    """
    logger.info(f"[{uuid}] Generating cells inside master Zarr...")

    data = tissue_cfg["data"]
    root_path = data["rootPath"]
    cells_cfg = data.get("cells") or {}
    seg_path = resolve_path(root_path, cells_cfg["segmentations"])
    out_zarr_path = os.path.join(master_zarr_dir, "cells")

    try:
        boundaries, cell_ids, source_attrs = read_cell_segmentations(uuid, seg_path)
    except Exception as e:
        logger.error(f"[{uuid}] Failed to read cell segmentations from {seg_path}: {e}")
        return 0

    n_cells = len(cell_ids)
    if boundaries.shape[0] != n_cells:
        logger.warning(
            f"[{uuid}] polygon count ({boundaries.shape[0]}) != cell id count ({n_cells}); "
            f"truncating to the smaller of the two."
        )
        n = min(boundaries.shape[0], n_cells)
        boundaries, cell_ids, n_cells = boundaries[:n], cell_ids[:n], n

    annotation_options: list[str] = []
    hierarchies: list[dict] = []

    # ---- which cells survive -------------------------------------------------
    ann_obs, ann_umap, ann_subset = (None, None, None)
    if anndata_bundle is not None:
        ann_obs, ann_umap, ann_subset = anndata_bundle

    if ann_obs is not None:
        ann_index = set(ann_obs.index)
        keep_idx = [i for i, cid in enumerate(cell_ids) if cid in ann_index]
        if not keep_idx:
            # Falling back to an unlabelled tissue here would exit 0 with every
            # AnnData annotation and the UMAP silently missing — the usual cause
            # is a barcode-format mismatch between the segmentation and the h5ad,
            # which only shows up once both are in hand.
            raise TissueConversionError(
                f"None of the {n_cells} segmented cells appear in the configured AnnData. "
                f"The barcode formats do not match: segmentation IDs look like "
                f"{cell_ids[:3]}, AnnData obs_names like {list(ann_obs.index[:3])}."
            )
        if len(keep_idx) < n_cells:
            logger.info(
                f"[{uuid}] Dropping {n_cells - len(keep_idx)}/{n_cells} segmented cells "
                f"absent from the AnnData."
            )
    else:
        keep_idx = list(range(n_cells))

    barcodes = [cell_ids[i] for i in keep_idx]
    obs = pd.DataFrame(index=pd.Index(barcodes, name='cell_id'))

    # ---- AnnData obs ---------------------------------------------------------
    if ann_obs is not None:
        aligned = ann_obs[~ann_obs.index.duplicated()].reindex(barcodes)
        for col in aligned.columns:
            values = aligned[col]
            if isinstance(values.dtype, pd.CategoricalDtype) or values.dtype == object:
                obs[col] = pd.Categorical(values.astype(str).fillna('Unassigned'))
            else:
                obs[col] = values.to_numpy()
            annotation_options.append(col)
        ann_cfg = cells_cfg.get("anndata") or {}
        hierarchies.extend(build_hierarchies(obs, ann_cfg.get("hierarchicalCategories")))

    # ---- CSV labels ---------------------------------------------------------
    csv_frames, csv_columns, csv_groupings = load_csv_label_frames(
        uuid, root_path, cells_cfg.get("csvLabels") or {},
        # 'None' is the always-present "All cells" grouping added below, so it is
        # taken even though it isn't in obs yet
        reserved_columns=list(obs.columns) + ['None'],
    )
    for frame in csv_frames:
        aligned = frame[~frame.index.duplicated()].reindex(barcodes)
        for col in aligned.columns:
            values = aligned[col]
            if values.dtype == object or isinstance(values.dtype, pd.CategoricalDtype):
                obs[col] = pd.Categorical(values.astype(str).replace('nan', 'Unassigned'))
            else:
                obs[col] = pd.Categorical(values.astype(str).replace('nan', 'Unassigned'))
            if col not in annotation_options:
                annotation_options.append(col)
    if csv_columns:
        hierarchies.extend(build_hierarchies(obs, csv_groupings))

    # ---- expression matrix --------------------------------------------------
    X = None
    gene_names: list[str] = []
    if ann_subset is not None and ann_subset.n_vars > 0:
        try:
            X, gene_names = _expression_for_barcodes(
                uuid, ann_subset.copy(), barcodes, normalize=True
            )
            logger.info(f"[{uuid}] Expression taken from the configured AnnData.")
        except Exception as e:
            logger.error(f"[{uuid}] Failed to build X from the AnnData: {e}")
            X = None
    if X is None:
        ex = _read_cell_feature_matrix(uuid, root_path)
        if ex is not None:
            try:
                X, gene_names = _expression_for_barcodes(uuid, ex, barcodes, normalize=True)
                logger.info(f"[{uuid}] Expression taken from cell_feature_matrix.")
            except Exception as e:
                logger.error(f"[{uuid}] Failed to build X from cell_feature_matrix: {e}")
                X = None
    if X is None:
        X = np.zeros((len(barcodes), 1), dtype=np.float32)
        gene_names = ['placeholder']

    var = pd.DataFrame(index=pd.Index(gene_names, name='gene'))
    obs['None'] = pd.Categorical(['All cells'] * len(barcodes))

    adata = sc.AnnData(X=X, obs=obs, var=var)

    if ann_umap is not None and ann_obs is not None:
        umap_df = pd.DataFrame(ann_umap, index=ann_obs.index)
        umap_df = umap_df[~umap_df.index.duplicated()]
        adata.obsm['X_umap'] = umap_df.reindex(barcodes).to_numpy(dtype=np.float32)

    # ---- polygons -----------------------------------------------------------
    polygon_offset = int(boundaries.shape[1])
    kept_boundaries = boundaries[np.asarray(keep_idx, dtype=np.int64)]
    adata.uns['polygon_offset'] = polygon_offset
    adata.uns['polygon_vertices'] = np.asarray(kept_boundaries, dtype=np.float32).flatten()

    n_unique_obs = [len(pd.unique(adata.obs[c])) for c in adata.obs.columns.tolist()]

    if os.path.exists(out_zarr_path):
        try:
            shutil.rmtree(out_zarr_path)
        except Exception as e:
            logger.warning(f"Failed to clear existing cells zarr directory {out_zarr_path}: {e}")

    logger.info(f"[{uuid}] Writing anndata to {out_zarr_path}")
    try:
        adata.write_zarr(out_zarr_path, chunks=(adata.shape[0], 5))
    except Exception as e:
        logger.error(f"[{uuid}] Failed to write AnnData zarr to {out_zarr_path}: {e}")
        return 0

    try:
        z_out = zarr.open(out_zarr_path, mode='a')
        if source_attrs:
            z_out.attrs.update(source_attrs)

        z_out.attrs['polygon_offset'] = polygon_offset
        z_out.attrs['obs_groups'] = adata.obs.columns.tolist()
        z_out.attrs['n_unique_obs'] = n_unique_obs
        z_out.attrs['annotation_dropdown_options'] = ['None'] + annotation_options
        # Gene-name ordering for the columns of X, so the app can map a gene to
        # its column for "view as counts".
        z_out.attrs['X_gene_names'] = list(gene_names)

        for obs_name in z_out.attrs['obs_groups']:
            try:
                cats = z_out.obs[obs_name].categories[:]
                z_out.obs[obs_name].attrs['categories'] = cats.tolist()
            except AttributeError:
                pass

        # Every declared grouping is written; the first is also exposed under the
        # original single-hierarchy key the app already reads.
        z_out.attrs['celltype_hierarchies'] = [
            {'celltype_hierarchy_levels': h['levels'], 'keys': h['keys']} for h in hierarchies
        ]
        if hierarchies:
            z_out.attrs['celltype_hierarchy'] = {
                'celltype_hierarchy_levels': hierarchies[0]['levels'],
                'keys': hierarchies[0]['keys'],
            }
        else:
            z_out.attrs['celltype_hierarchy'] = {'celltype_hierarchy_levels': [], 'keys': {}}
    except Exception as e:
        logger.error(f"[{uuid}] Failed to open or update metadata on the created cells zarr: {e}")
        return 0

    return adata.n_obs


# ---------------------------------------------------------------------------
# transcripts
# ---------------------------------------------------------------------------

def process_gene_worker(gene_idx, pos_data, qv_data, positions_group, q_scores_group, compressor):
    positions_group.create_dataset(str(gene_idx), data=pos_data, chunks=True, compressor=compressor)
    q_scores_group.create_dataset(str(gene_idx), data=qv_data, chunks=True, compressor=compressor)


def reformat_and_update_transcripts(
    uuid: str,
    positions_path: str,
    density_path: str | None,
    master_zarr_dir: str,
    max_workers: int = 8,
):
    """
    Transform the transcript points (transcripts.parquet, or GeoJSON) into the
    app's per-gene Zarr layout inside the master OME-Zarr, and copy the density
    tile over from transcripts.zarr.zip when one is configured.
    """
    logger.info(f"[{uuid}] Starting transcripts transformation inside master Zarr...")

    transcripts_transformed = os.path.join(master_zarr_dir, "transcripts")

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
        logger.error(f"[{uuid}] Failed to initialize transcripts Zarr output: {e}")
        return

    try:
        if positions_path.endswith('.parquet'):
            df = pd.read_parquet(
                positions_path,
                columns=['feature_name', 'x_location', 'y_location', 'qv'],
            )
        else:
            logger.info(f"[{uuid}] Reading transcript positions as GeoJSON: {positions_path}")
            df = read_transcripts_from_geojson(positions_path)
    except Exception as e:
        logger.error(f"[{uuid}] Failed to read transcript positions {positions_path}: {e}")
        return

    if df.empty or 'feature_name' not in df.columns:
        logger.warning(
            f"[{uuid}] Transcripts DataFrame is empty or missing 'feature_name'. Skipping."
        )
        return

    # feature_name may come in as bytes (e.g. object dtype of bytes from some Parquet writers)
    if df['feature_name'].map(lambda v: isinstance(v, bytes)).any():
        df['feature_name'] = df['feature_name'].map(
            lambda v: v.decode('utf-8') if isinstance(v, bytes) else v
        )

    all_genes = sorted(df['feature_name'].dropna().unique().tolist())
    gene_names = [
        g for g in all_genes
        if not (g.lower().startswith('negcontrol') or g.lower().startswith('unassignedcodeword'))
    ]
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
                logger.info(f"[{uuid}] Created zarr datasets for {processed_count}/{num_genes} genes")

    positions_group.attrs.update({
        'gene_names': gene_names,
        'info': 'z.positions[i] contains flat array of x,y coordinates'
    })
    q_scores_group.attrs.update({'gene_names': gene_names})
    zarr_root.attrs["number_genes"] = num_genes

    if density_path:
        if not (density_path.endswith('.zarr.zip') or density_path.endswith('.zarr')):
            logger.warning(
                f"[{uuid}] transcripts.density expects a transcripts.zarr.zip; "
                f"'{density_path}' is not a zarr store, so no density tile was copied."
            )
        else:
            try:
                tz = zarr.open(density_path, mode='r')
                zarr_root.attrs.update(tz.attrs)
                zarr_root.attrs["number_genes"] = num_genes

                if 'density' in tz and 'gene' in tz['density']:
                    if 'density' not in zarr_root:
                        zarr_root.create_group('density')
                    zarr.copy(tz['density/gene'], zarr_root['density'], name='gene', if_exists='replace')
            except Exception as e:
                logger.error(f"[{uuid}] Failed to copy density from {density_path}: {e}")

    logger.info(f"[{uuid}] Transcripts transformation completed.")


# ---------------------------------------------------------------------------
# images
# ---------------------------------------------------------------------------

JPEG2000_COMPRESSIONS = (33003, 33004, 33005, 34712)  # APERIO_JP2000_*/JPEG2000/JP2000


def _count_corrupt_tiles(path):
    """
    Decode every JPEG-2000 tile in the full-resolution IFD(s) of a single
    morphology channel file and count how many fail to decode.

    Opened with is_ome=False on purpose: that reads THIS file's own tiles
    instead of triggering tifffile's multi-file OME assembly (which would
    re-fail on the whole set). Pages that aren't JPEG-2000 compressed are
    skipped rather than counted as corrupt. Returns (n_bad, n_total).
    """
    n_bad = 0
    n_total = 0
    with tifffile.TiffFile(path, is_ome=False) as tif:
        fh = tif.filehandle
        for page in tif.pages:
            if int(getattr(page, 'compression', 0)) not in JPEG2000_COMPRESSIONS:
                continue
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


def read_alignment_matrix(path: str) -> np.ndarray | None:
    """
    Read a Xenium image-alignment matrix CSV (3x3, usually headerless) as a
    float array. Returns None when it can't be parsed.
    """
    try:
        m = np.loadtxt(path, delimiter=',')
    except Exception:
        try:
            m = pd.read_csv(path, header=None).to_numpy(dtype=np.float64)
        except Exception as e:
            logger.error(f"Failed to read alignment matrix {path}: {e}")
            return None
    m = np.asarray(m, dtype=np.float64)
    if m.shape == (2, 3):
        m = np.vstack([m, [0.0, 0.0, 1.0]])
    if m.shape != (3, 3):
        logger.error(f"Alignment matrix {path} has shape {m.shape}; expected 3x3 (or 2x3).")
        return None
    return m


def aligned_output_shape(
    matrix: np.ndarray,
    src_shape: tuple[int, int],
    reference_shape: tuple[int, int],
) -> tuple[int, int]:
    """
    Canvas needed to hold a warped image without cropping it: the reference grid,
    grown if the transformed source lands outside it. merge_channels_to_ome_tiff
    pads every other channel up to the largest canvas, so growing here costs
    nothing but keeps the aligned image's edges.
    """
    h, w = src_shape
    corners = np.array([[0, 0, 1], [w, 0, 1], [0, h, 1], [w, h, 1]], dtype=np.float64).T
    tx = matrix @ corners
    max_x = float(np.max(tx[0]))
    max_y = float(np.max(tx[1]))
    return (
        max(reference_shape[0], int(np.ceil(max_y))),
        max(reference_shape[1], int(np.ceil(max_x))),
    )


def apply_alignment(channels: np.ndarray, matrix: np.ndarray, out_shape: tuple[int, int]) -> np.ndarray:
    """
    Warp every channel of a (C, Y, X) stack onto the reference image's pixel grid
    with the affine part of a 3x3 Xenium alignment matrix.

    Uses OpenCV when available (fast, matches 10x's own conversion tooling) and
    falls back to scipy.ndimage, which needs the inverse mapping.
    """
    H, W = out_shape
    warped = np.empty((channels.shape[0], H, W), dtype=channels.dtype)

    try:
        import cv2
        M = matrix[:2, :].astype(np.float64)
        for c in range(channels.shape[0]):
            warped[c] = cv2.warpAffine(
                channels[c], M, (W, H), flags=cv2.INTER_LINEAR, borderValue=0
            )
        return warped
    except ImportError:
        logger.warning("OpenCV not available; applying the alignment matrix with scipy.ndimage.")

    from scipy import ndimage
    inv = np.linalg.inv(matrix)
    for c in range(channels.shape[0]):
        warped[c] = ndimage.affine_transform(
            channels[c],
            inv[:2, :2],
            offset=inv[:2, 2],
            output_shape=(H, W),
            order=1,
            mode='constant',
            cval=0,
        )
    return warped


def _read_legacy_channels(uuid: str, path: str, name: str) -> np.ndarray | None:
    """
    Pre-v4 Xenium morphology file: validate every JPEG-2000 tile and drop the
    whole channel if any tile is corrupt (that is what the legacy conversion
    did), then read the full-resolution plane(s) as (C, Y, X).
    """
    try:
        n_bad, n_total = _count_corrupt_tiles(path)
    except Exception as e:
        logger.error(f"[{uuid}] could not validate '{name}' ({os.path.basename(path)}): {e}")
        return None
    if n_bad:
        logger.warning(
            f"[{uuid}] EXCLUDING channel '{name}' — {n_bad}/{n_total} corrupt tiles: "
            f"{os.path.basename(path)}"
        )
        return None
    if n_total:
        logger.info(f"[{uuid}] channel '{name}' OK ({n_total} tiles): {os.path.basename(path)}")
    else:
        logger.info(
            f"[{uuid}] channel '{name}' has no JPEG-2000 tiles to validate: {os.path.basename(path)}"
        )

    try:
        with tifffile.TiffFile(path, is_ome=False) as tif:
            arr = tif.series[0].asarray()
    except Exception as e:
        logger.error(f"[{uuid}] failed to read '{name}' ({path}): {e}")
        return None
    return _as_cyx(arr)


def _read_modern_channels(uuid: str, path: str, name: str) -> np.ndarray | None:
    """XOA v4+ / user-supplied OME-TIFF: read the full-resolution series as (C, Y, X)."""
    try:
        with tifffile.TiffFile(path, is_ome=False) as tif:
            arr = tif.series[0].asarray()
            spp = tif.pages[0].samplesperpixel or 1
    except Exception as e:
        logger.error(f"[{uuid}] failed to read '{name}' ({path}): {e}")
        return None
    if spp > 1 and arr.ndim == 3 and arr.shape[-1] == spp:
        arr = np.moveaxis(arr, -1, 0)  # interleaved RGB -> channel-first
    return _as_cyx(arr)


def _as_cyx(arr: np.ndarray) -> np.ndarray:
    """Normalize a read plane/stack to (C, Y, X)."""
    arr = np.squeeze(arr)
    if arr.ndim == 2:
        return arr[np.newaxis, :, :]
    if arr.ndim == 3:
        return arr
    return arr.reshape(-1, arr.shape[-2], arr.shape[-1])


def _tiff_yx_shape(path: str) -> tuple[int, int] | None:
    """
    The (height, width) of a TIFF's full-resolution image, ignoring any channel
    and sample axes. Interleaved data (samplesperpixel > 1, e.g. an RGB
    brightfield) keeps its samples in the LAST axis, so the trailing two axes are
    (width, samples) there rather than (height, width) — reading shape[-2:]
    blindly would yield a nonsense grid. Returns None if it can't be read.
    """
    try:
        with tifffile.TiffFile(path, is_ome=False) as tif:
            shape = tif.series[0].shape
            spp = tif.pages[0].samplesperpixel or 1
    except Exception as e:
        logger.debug(f"Could not read dimensions of {path}: {e}")
        return None
    if len(shape) < 2:
        return None
    if spp > 1 and shape[-1] == spp:
        shape = shape[:-1]          # drop the interleaved sample axis
        if len(shape) < 2:
            return None
    return int(shape[-2]), int(shape[-1])


def channel_names_for_entry(config_key: str, n_channels: int) -> list[str]:
    """
    Channel display names for one config image entry. The config key always wins
    over whatever the TIFF's own OME-XML says — that is the point of keying
    images by channel name. A file contributing several channels is expanded to
    '<key> 0', '<key> 1', ...
    """
    if n_channels <= 1:
        return [config_key]
    return [f"{config_key} {i}" for i in range(n_channels)]


def prepare_image_channels(
    uuid: str,
    tissue_cfg: dict,
) -> tuple[list[np.ndarray], list[str]]:
    """
    Read every image declared in the config into channel stacks and name them.

    Per image, `legacyXeniumTif` selects the pre-v4 handling (per-file
    JPEG-2000 tile validation, corrupt channels excluded) or the v4+ handling.

    An `alignmentMatrix` warps that image onto the reference grid — the pixel
    grid of the first *unaligned* image, since alignment matrices are expressed
    relative to the morphology image the run is registered against. An already
    aligned image is never used as the reference, and a channel excluded for
    corrupt tiles doesn't shift it either.

    Channel names come from the config keys and override whatever the TIFF itself
    says; a multi-channel file is expanded to '<key> 0', '<key> 1', ...
    """
    root_path = tissue_cfg["data"]["rootPath"]
    entries = _image_entries(tissue_cfg)
    stacks: list[np.ndarray] = []
    names: list[str] = []

    # The reference grid is fixed up front from the first image with no alignment
    # matrix, so it can't depend on read order or on a channel being dropped.
    reference_shape: tuple[int, int] | None = None
    for ch_name, img in entries:
        if img.get("alignmentMatrix"):
            continue
        ref_path = resolve_path(root_path, img["path"])
        reference_shape = _tiff_yx_shape(ref_path)
        if reference_shape is None:
            logger.warning(
                f"[{uuid}] Could not read the dimensions of '{ch_name}' ({ref_path}); "
                f"trying the next unaligned image as the alignment reference."
            )
            continue
        logger.info(
            f"[{uuid}] Alignment reference grid: '{ch_name}' {reference_shape[0]}x{reference_shape[1]}"
        )
        break

    for ch_name, img in entries:
        path = resolve_path(root_path, img["path"])
        legacy = bool(img.get("legacyXeniumTif"))

        if legacy:
            channels = _read_legacy_channels(uuid, path, ch_name)
        else:
            channels = _read_modern_channels(uuid, path, ch_name)
        if channels is None:
            continue

        matrix_rel = img.get("alignmentMatrix")
        if matrix_rel:
            matrix = read_alignment_matrix(resolve_path(root_path, matrix_rel))
            if matrix is None:
                logger.error(
                    f"[{uuid}] Skipping channel '{ch_name}': its alignment matrix could not be read."
                )
                continue
            if reference_shape is None:
                # nothing unaligned to register against; align in place
                reference_shape = (channels.shape[1], channels.shape[2])
                logger.warning(
                    f"[{uuid}] No unaligned image to use as the alignment reference; "
                    f"aligning '{ch_name}' onto its own grid."
                )
            logger.info(f"[{uuid}] Aligning '{ch_name}' onto the reference image grid.")
            try:
                out_shape = aligned_output_shape(
                    matrix, (channels.shape[1], channels.shape[2]), reference_shape
                )
                channels = apply_alignment(channels, matrix, out_shape)
            except Exception as e:
                logger.error(f"[{uuid}] Failed to align '{ch_name}': {e}")
                continue

        stacks.append(channels)
        names.extend(channel_names_for_entry(ch_name, channels.shape[0]))

    return stacks, names


def merge_channels_to_ome_tiff(
    uuid: str,
    stacks: list[np.ndarray],
    names: list[str],
    merged_path: str,
) -> str | None:
    """
    Pad every channel stack to a common canvas and write a single multi-channel
    OME-TIFF. Written through a memory-mapped file one channel at a time so peak
    RAM stays at about one channel.
    """
    if not stacks:
        return None

    max_y = max(s.shape[1] for s in stacks)
    max_x = max(s.shape[2] for s in stacks)
    n_channels = sum(s.shape[0] for s in stacks)
    dtype = np.result_type(*[s.dtype for s in stacks])

    if os.path.exists(merged_path):
        try:
            os.remove(merged_path)
        except Exception as e:
            logger.warning(f"[{uuid}] could not remove stale merged file: {e}")

    logger.info(
        f"[{uuid}] Merging {n_channels} channel(s) onto a {max_y}x{max_x} canvas: {names}"
    )
    try:
        merged = tifffile.memmap(
            merged_path,
            shape=(n_channels, max_y, max_x),
            dtype=dtype,
            bigtiff=True,
            ome=True,
            photometric='minisblack',
            metadata={'axes': 'CYX', 'Channel': {'Name': names}},
        )
        out_idx = 0
        for stack in stacks:
            for c in range(stack.shape[0]):
                logger.info(f"[{uuid}]   Writing channel {out_idx} ({names[out_idx]})...")
                plane = stack[c]
                merged[out_idx] = 0
                merged[out_idx, :plane.shape[0], :plane.shape[1]] = plane
                out_idx += 1
                merged.flush()
        del merged
    except Exception as e:
        logger.error(f"[{uuid}] Failed to write merged OME-TIFF: {e}")
        return None

    return merged_path


def run_bioformats2raw(uuid: str, source_file_path: str, target_dir: str, zarr_name: str) -> bool:
    """Convert an OME-TIFF to a pyramidal OME-Zarr named `zarr_name` in `target_dir`."""
    zarr_out_path = os.path.join(target_dir, zarr_name)
    if os.path.exists(zarr_out_path):
        try:
            shutil.rmtree(zarr_out_path)
        except Exception as e:
            logger.warning(f"Failed to clear existing OME-Zarr directory {zarr_out_path}: {e}")

    logger.info(f"[{uuid}] Starting bioformats2raw conversion...")
    bash_script = f"""
    cd "{target_dir}"
    # point JNA at the conda env's lib (sibling of bioformats2raw's bin) so the
    # native blosc library is found on any platform
    export JAVA_OPTS="$JAVA_OPTS -Djna.library.path=$(dirname "$(dirname "$(command -v bioformats2raw)")")/lib"
    bioformats2raw "{source_file_path}" {zarr_name} --max-workers 8 -p
    """
    try:
        subprocess.run(bash_script, shell=True, check=True, executable='/bin/bash')
    except subprocess.CalledProcessError as e:
        logger.error(f"[{uuid}] bioformats2raw failed: {e}")
        return False

    if not os.path.exists(zarr_out_path):
        logger.error(f"[{uuid}] bioformats2raw completed but output {zarr_out_path} not created!")
        return False
    return True


def finalize_zarr_metadata_and_thumbnail(uuid: str, zarr_dir: str, channel_names: list[str]) -> None:
    """
    Write omero channel metadata (config channel names, colors and data-driven
    contrast limits) into the OME-Zarr .zattrs and save a composite RGB
    thumbnail.png next to it.
    """
    zattrs_path = os.path.join(zarr_dir, "0", ".zattrs")
    if not os.path.exists(zattrs_path):
        matches = glob.glob(os.path.join(zarr_dir, "**", ".zattrs"), recursive=True)
        if not matches:
            logger.error(f"[{uuid}] Could not find .zattrs in {zarr_dir}")
            return
        zattrs_path = matches[0]

    try:
        with open(zattrs_path) as f:
            zattrs = json.load(f)

        datasets = zattrs["multiscales"][0]["datasets"]
        paths = [d["path"] for d in datasets]
        # a mid pyramid level is enough for contrast limits and cheap to read;
        # the smallest level is the thumbnail
        contrast_level = paths[len(paths) // 2]
        thumb_level = paths[-1]

        root = zarr.group(store=zarr.DirectoryStore(os.path.join(zarr_dir, "0")))
        contrast_data = root[contrast_level]
        thumb_data = root[thumb_level]

        n_channels = contrast_data.shape[-4] if contrast_data.ndim >= 4 else 1
        h, w = thumb_data.shape[-2], thumb_data.shape[-1]
        thumbnail_rgb = np.zeros((h, w, 3), dtype=np.float32)
        # blue, green, magenta, yellow, cyan, red — matching DEFAULT_HEX_COLORS
        rgb_multipliers = [(0, 0, 1), (0, 1, 0), (1, 0, 1), (1, 1, 0), (0, 1, 1), (1, 0, 0)]

        channels = []
        for i in range(n_channels):
            label = channel_names[i] if i < len(channel_names) else f"Channel {i}"
            color = DEFAULT_HEX_COLORS[i % len(DEFAULT_HEX_COLORS)]

            data_slice = np.asarray(contrast_data[0, i, 0, :, :])
            c_min = float(np.min(data_slice))
            c_max = float(np.max(data_slice))
            c_start = float(np.percentile(data_slice, 1))
            c_end = float(np.percentile(data_slice, 99))
            # failsafe: a uniform/blank channel would divide by zero in Viv's WebGL
            if c_start == c_end:
                c_end = c_start + 1.0

            channels.append({
                "active": True,
                "coefficient": 1.0,
                "color": color,
                "family": "linear",
                "inverted": False,
                "label": label,
                "window": {
                    "min": int(c_min * 0.66),
                    "max": int(c_max * 0.66) or 1,
                    "start": c_start,
                    "end": c_end,
                },
            })

            if i < len(rgb_multipliers):
                t_slice = np.asarray(thumb_data[0, i, 0, :, :]).astype(np.float32)
                norm_slice = np.clip((t_slice - c_start) / (c_end - c_start), 0, 1)
                r_mult, g_mult, b_mult = rgb_multipliers[i]
                thumbnail_rgb[:, :, 0] += norm_slice * r_mult
                thumbnail_rgb[:, :, 1] += norm_slice * g_mult
                thumbnail_rgb[:, :, 2] += norm_slice * b_mult

        zattrs["omero"] = {"version": "0.4", "name": "Tissue Image", "channels": channels}
        with open(zattrs_path, 'w') as f:
            json.dump(zattrs, f, indent=2)
        logger.info(f"[{uuid}] Injected omero metadata for {len(channels)} channel(s).")

        img = Image.fromarray(np.clip(thumbnail_rgb * 255, 0, 255).astype(np.uint8))
        max_dim = 512
        if max(img.width, img.height) > max_dim:
            scale = max_dim / max(img.width, img.height)
            img = img.resize(
                (max(1, int(img.width * scale)), max(1, int(img.height * scale))),
                Image.LANCZOS,
            )
        img.save(os.path.join(zarr_dir, "thumbnail.png"))

        ome_dir = os.path.join(zarr_dir, "OME")
        if os.path.exists(ome_dir):
            shutil.rmtree(ome_dir)
    except Exception as e:
        logger.error(f"[{uuid}] Failed to finalize zarr metadata/thumbnail: {e}")


def convert_single_modern_image(uuid: str, source_file_path: str, target_dir: str, zarr_name: str) -> bool:
    """
    XOA v4+ single-image path: rewrite the OME-TIFF with omeconvert.py (adds the
    pyramid 10x's own conversion tutorial produces) and run bioformats2raw on it.

    omeconvert.py writes its output next to its input, so it is pointed at a
    symlink inside `target_dir` — the rewritten file then lands in the output
    directory instead of the (possibly read-only) input data directory.
    """
    logger.info(f"[{uuid}] Running omeconvert.py...")
    script_dir = os.path.dirname(os.path.abspath(__file__))
    omeconvert = os.path.join(script_dir, "omeconvert.py")

    link_path = os.path.join(target_dir, f"{uuid}-source.ome.tif")
    for stale in (link_path, link_path.replace('.ome.tif', '.ome.ome.tif')):
        if os.path.lexists(stale):
            try:
                os.remove(stale)
            except Exception as e:
                logger.warning(f"[{uuid}] could not remove stale {stale}: {e}")
    try:
        os.symlink(os.path.abspath(source_file_path), link_path)
        convert_input = link_path
    except Exception as e:
        logger.warning(f"[{uuid}] Could not symlink the source image ({e}); converting in place.")
        convert_input = source_file_path

    merged_tiff = convert_input.replace('.ome.tif', '.ome.ome.tif')  # this is what 10x names it

    try:
        subprocess.run(
            f'python "{omeconvert}" "{convert_input}"',
            shell=True, check=True, executable='/bin/bash',
        )
        logger.info(f"[{uuid}] omeconvert.py channel merging complete!")
    except subprocess.CalledProcessError as e:
        logger.error(f"[{uuid}] omeconvert.py failed: {e}")

    if not os.path.exists(merged_tiff):
        logger.error(
            f"[{uuid}] Converted image {merged_tiff} was not produced (see omeconvert.py "
            f"error above); skipping bioformats2raw for this tissue."
        )
        if os.path.lexists(link_path):
            os.remove(link_path)
        return False

    ok = run_bioformats2raw(uuid, merged_tiff, target_dir, zarr_name)
    for tmp in (merged_tiff, link_path):
        try:
            if os.path.lexists(tmp):
                os.remove(tmp)
        except Exception:
            pass
    return ok


def process_images(uuid: str, tissue_cfg: dict, target_dir: str, zarr_name: str) -> bool:
    """
    Convert a tissue's configured images into the master OME-Zarr `zarr_name`.

    A single non-legacy image with no alignment matrix goes straight through the
    v4+ omeconvert path. Anything else (legacy Xenium channel files, several
    images, or an alignment matrix) is read per-image, aligned, merged into one
    multi-channel OME-TIFF and then converted.
    """
    entries = _image_entries(tissue_cfg)
    if not entries:
        logger.warning(f"[{uuid}] No images configured; skipping image conversion.")
        return False

    root_path = tissue_cfg["data"]["rootPath"]

    if (
        len(entries) == 1
        and not entries[0][1].get("legacyXeniumTif")
        and not entries[0][1].get("alignmentMatrix")
    ):
        ch_name, img = entries[0]
        source = resolve_path(root_path, img["path"])
        logger.info(f'>>> Converting {source} (XOA v4+ path) <<<')
        if not convert_single_modern_image(uuid, source, target_dir, zarr_name):
            return False
        names = channel_names_for_entry(ch_name, _n_channels_in_tiff(source))
        finalize_zarr_metadata_and_thumbnail(uuid, os.path.join(target_dir, zarr_name), names)
        return True

    logger.info(f'>>> Converting {len(entries)} configured image(s) <<<')
    stacks, names = prepare_image_channels(uuid, tissue_cfg)
    if not stacks:
        logger.error(f"[{uuid}] No usable image channels — skipping image conversion.")
        return False

    merged_path = os.path.join(target_dir, f"{uuid}-merged.ome.tif")
    if merge_channels_to_ome_tiff(uuid, stacks, names, merged_path) is None:
        return False
    # channel planes are on disk now; release the read stacks before conversion
    del stacks

    ok = run_bioformats2raw(uuid, merged_path, target_dir, zarr_name)
    try:
        os.remove(merged_path)
    except Exception:
        pass
    if not ok:
        return False

    finalize_zarr_metadata_and_thumbnail(uuid, os.path.join(target_dir, zarr_name), names)
    return True


# ---------------------------------------------------------------------------
# manifest
# ---------------------------------------------------------------------------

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
        if 'X' in z and 'shape' in z['X'].attrs:
            return int(z['X'].attrs['shape'][0])
        if 'X' in z and hasattr(z['X'], 'shape') and len(z['X'].shape) == 2:
            return int(z['X'].shape[0])
        if 'obs' in z:
            obs = z['obs']
            idx_key = obs.attrs.get('_index', '_index')
            if idx_key in obs:
                return int(len(obs[idx_key]))
    except Exception as e:
        logger.warning(f"Could not read cell count from {cells_path}: {e}")
    return 0


def read_gene_panel_metadata(master_zarr_dir: str) -> tuple[str, str, str | None]:
    """(species, tissueType, chemistry_version) from the zarr's gene_panel.json."""
    species, tissue_type, chem = "Unknown", "Unknown Type", None
    gene_panel = os.path.join(master_zarr_dir, "gene_panel.json")
    if not os.path.exists(gene_panel):
        return species, tissue_type, chem
    try:
        with open(gene_panel) as f:
            gp = json.load(f)
        payload = gp.get("payload", {})
        panel_info = payload.get("panel", {})
        species = panel_info.get("species", species)
        tissue_type = panel_info.get("tissue", tissue_type)
        chem = payload.get("chemistry", {}).get("version")
    except Exception as e:
        logger.warning(f"Failed to parse {gene_panel}: {e}")
    return species, tissue_type, chem


def write_tissue_info(master_zarr_dir: str, tissue_id: str, tissue_cfg: dict, uuid: str) -> None:
    """
    Persist which tissue a `<uuid>.zarr` belongs to. This is what lets a rerun
    (--skip-tiff-processing) and --manifest find the right output directory for a
    tissue instead of minting a new uuid.
    """
    info = {
        "uuid": uuid,
        "tissueId": tissue_id,
        "majorLabel": tissue_cfg.get("majorLabel", tissue_id),
        "description": tissue_cfg.get("description", tissue_id),
        "platform": tissue_cfg.get("platform", "Xenium"),
    }
    try:
        with open(os.path.join(master_zarr_dir, TISSUE_INFO_NAME), 'w') as f:
            json.dump(info, f, indent=4)
    except Exception as e:
        logger.warning(f"Failed to write {TISSUE_INFO_NAME} in {master_zarr_dir}: {e}")


def read_tissue_info(master_zarr_dir: str) -> dict:
    path = os.path.join(master_zarr_dir, TISSUE_INFO_NAME)
    if not os.path.exists(path):
        return {}
    try:
        with open(path) as f:
            return json.load(f)
    except Exception as e:
        logger.warning(f"Failed to read {path}: {e}")
        return {}


def existing_uuid_for_tissue(output_path: str, tissue_id: str) -> str | None:
    """Find an already-processed `<uuid>.zarr` in outputPath for this tissue."""
    for zarr_dir in sorted(glob.glob(os.path.join(output_path, "*.zarr"))):
        if not os.path.isdir(zarr_dir):
            continue
        info = read_tissue_info(zarr_dir)
        if info.get("tissueId") == tissue_id:
            return os.path.basename(zarr_dir)[:-len(".zarr")]
    return None


def build_manifest_entry(master_zarr_dir: str, tissue_id: str, tissue_cfg: dict | None) -> dict:
    """
    Build one tissue-set-manifest entry from what is persisted on disk, with the
    config (when available) as the source of truth for the labels it owns.
    """
    info = read_tissue_info(master_zarr_dir)
    species, tissue_type, chem = read_gene_panel_metadata(master_zarr_dir)

    if tissue_cfg:
        major_label = tissue_cfg.get("majorLabel", tissue_id)
        description = tissue_cfg.get("description", tissue_id)
        platform = tissue_cfg.get("platform", "Xenium")
    else:
        major_label = info.get("majorLabel", tissue_id)
        description = info.get("description", tissue_id)
        platform = info.get("platform", "Xenium")

    if chem and platform == "Xenium":
        platform = f"Xenium {chem}"

    return {
        "majorLabel": major_label,
        "description": description,
        "nCells": format_cell_count(count_cells_in_zarr(master_zarr_dir)),
        "filterableMetadata": {
            "tissueType": tissue_type,
            "platform": platform,
            "species": species,
        },
        "channels": read_channels_from_zarr(master_zarr_dir),
    }


def write_manifest(output_path: str, tissue_set_metadata: dict) -> str:
    manifest_path = os.path.join(output_path, MANIFEST_NAME)
    with open(manifest_path, "w") as f:
        json.dump(tissue_set_metadata, f, indent=4)
    logger.info(f"Generated manifest file: {manifest_path}")
    return manifest_path


def generate_manifest_only(config: dict) -> bool:
    """
    Regenerate ONLY tissue-set-manifest.json from the already-processed zarrs in
    the config's outputPath. Performs no data conversion and writes nothing
    except the manifest itself. Returns False if no manifest was written.
    """
    output_path = config["outputPath"]
    if not os.path.isdir(output_path):
        logger.error(f"outputPath does not exist: '{output_path}'")
        return False

    zarr_dirs = sorted(d for d in glob.glob(os.path.join(output_path, "*.zarr")) if os.path.isdir(d))
    if not zarr_dirs:
        logger.error(f"No *.zarr directories found in {output_path}; nothing to build a manifest from.")
        return False

    logger.info(f"=== Generating manifest only for {len(zarr_dirs)} zarr(s) in {output_path} ===")

    tissues = config.get("tissues") or {}
    tissue_set_metadata = {}
    for zarr_dir in zarr_dirs:
        uuid = os.path.basename(zarr_dir)[:-len(".zarr")]
        info = read_tissue_info(zarr_dir)
        tissue_id = info.get("tissueId")

        # Neither a tissue_info.json nor a cells store means this was never
        # finished (e.g. a run aborted mid-tissue); a manifest entry for it would
        # put an unopenable tissue card in the app.
        if not info and not os.path.exists(os.path.join(zarr_dir, "cells")):
            logger.warning(f"[{uuid}] Skipping {zarr_dir}: no {TISSUE_INFO_NAME} and no cells store.")
            continue

        tissue_cfg = tissues.get(tissue_id) if tissue_id else None
        if tissue_cfg is None:
            logger.warning(
                f"[{uuid}] {TISSUE_INFO_NAME} missing or its tissue is not in the config; "
                f"falling back to what is stored in the zarr."
            )
        tissue_set_metadata[uuid] = build_manifest_entry(zarr_dir, tissue_id or uuid, tissue_cfg)

    if not tissue_set_metadata:
        logger.error(f"No completed tissues found in {output_path}; no manifest written.")
        return False

    write_manifest(output_path, tissue_set_metadata)
    logger.info("=== Manifest Generation Completed ===")
    return True


# ---------------------------------------------------------------------------
# conversion driver
# ---------------------------------------------------------------------------

def needs_bioformats(config: dict, skip_tiff: bool) -> bool:
    if skip_tiff:
        return False
    return any(_image_entries(t) for t in (config.get("tissues") or {}).values())


def check_bioformats_available() -> bool:
    try:
        subprocess.run(
            "bioformats2raw --help >/dev/null",
            shell=True, check=True, executable='/bin/bash',
        )
        return True
    except subprocess.CalledProcessError:
        logger.error("Need to install bioformats2raw. Run `$ conda install -c ome bioformats2raw`")
        return False


def _multi_tissue_anndata_paths(config: dict) -> list[str]:
    """Distinct absolute paths of multi-tissue AnnData objects used by the config."""
    paths = []
    for tissue_cfg in (config.get("tissues") or {}).values():
        ann = ((tissue_cfg.get("data") or {}).get("cells") or {}).get("anndata")
        if ann and ann.get("isMultiTissue") and ann["path"] not in paths:
            paths.append(ann["path"])
    return paths


def _validate_anndata_contents(config: dict, shared_adatas: dict) -> list[str]:
    """
    Check what only the AnnData files themselves can tell us — that the obs
    columns, split column/key and UMAP the config names actually exist — before
    any conversion runs.

    The multi-tissue objects are already in memory; a per-tissue object is opened
    in backed mode so only its obs is read, then closed again.
    """
    errors: list[str] = []

    for tissue_id, tissue_cfg in (config.get("tissues") or {}).items():
        ann = ((tissue_cfg.get("data") or {}).get("cells") or {}).get("anndata")
        if not ann:
            continue

        is_multi = bool(ann.get("isMultiTissue"))
        if is_multi:
            adata = shared_adatas.get(ann["path"])
            if adata is None:
                errors.append(f"[{tissue_id}] cells.anndata could not be read: {ann['path']}")
                continue
            obs_columns, obsm_keys = list(adata.obs.columns), list(adata.obsm.keys())
            split_col = ann.get("splitObsColumn")
            if split_col not in obs_columns:
                errors.append(
                    f"[{tissue_id}] cells.anndata.splitObsColumn '{split_col}' is not an obs "
                    f"column (available: {obs_columns})."
                )
            elif not (adata.obs[split_col].astype(str) == str(ann.get("splitKey"))).any():
                present = sorted(set(adata.obs[split_col].astype(str)))[:20]
                errors.append(
                    f"[{tissue_id}] cells.anndata.splitKey '{ann.get('splitKey')}' matches no "
                    f"cells in obs column '{split_col}' (values present: {present})."
                )
        else:
            path = resolve_path(tissue_cfg["data"]["rootPath"], ann["path"])
            try:
                import anndata as ad
                backed = ad.read_h5ad(path, backed='r')
                obs_columns, obsm_keys = list(backed.obs.columns), list(backed.obsm.keys())
                if backed.file is not None:
                    backed.file.close()
            except Exception as e:
                errors.append(f"[{tissue_id}] cells.anndata could not be read ({path}): {e}")
                continue

        missing_obs = [c for c in ann.get("obsToKeep") or [] if c not in obs_columns]
        if missing_obs:
            errors.append(
                f"[{tissue_id}] cells.anndata.obsToKeep columns {missing_obs} are not in obs "
                f"(available: {obs_columns})."
            )
        umap = ann.get("umap")
        if umap:
            key = umap.split('/', 1)[1] if umap.startswith('obsm/') else umap
            if key not in obsm_keys:
                errors.append(
                    f"[{tissue_id}] cells.anndata.umap '{umap}' is not in obsm (available: {obsm_keys})."
                )

    return errors


def run_conversion(config: dict, skip_tiff_processing: bool, threads: int = 8) -> bool:
    """Convert every tissue in the config. Returns False if the run was aborted."""
    output_path = config["outputPath"]
    tissues = config["tissues"]

    # A multi-tissue AnnData is shared by every tissue, so read it once up front
    # and hold it until the last tissue is done. Per-tissue AnnData objects are
    # instead read inside the loop and released immediately, so only one is ever
    # resident.
    shared_adatas: dict[str, sc.AnnData] = {}
    for path in _multi_tissue_anndata_paths(config):
        adata = load_anndata_object(path)
        if adata is not None:
            shared_adatas[path] = adata

    # Anything wrong inside the AnnData files is a config error too, and long
    # conversions must not be lost to one discovered halfway through.
    ann_errors = _validate_anndata_contents(config, shared_adatas)
    if ann_errors:
        logger.error(f"{len(ann_errors)} AnnData problem(s):")
        for e in ann_errors:
            logger.error(f"  ERROR    {e}")
        logger.error("Aborting before any processing. Fix the config and re-run.")
        return False

    os.makedirs(output_path, exist_ok=True)
    logger.info(f"=== Starting Data Prep Pipeline for {len(tissues)} tissue(s) ===")

    tissue_set_metadata = {}

    def abort(tissue_id: str, reason: str, partial_zarr_dir: str | None = None) -> None:
        """
        Stop the run without leaving the manifest describing a state that isn't on
        disk: tissues finished before this one keep their entries, the failed one
        gets none.

        The failed tissue's half-built zarr is removed so it can't linger as an
        orphan that no manifest references and no rerun reuses.
        """
        logger.error(f"[{tissue_id}] {reason}")
        if partial_zarr_dir and os.path.isdir(partial_zarr_dir):
            if os.path.exists(os.path.join(partial_zarr_dir, TISSUE_INFO_NAME)):
                logger.warning(
                    f"[{tissue_id}] Leaving the previously completed {partial_zarr_dir} in place; "
                    f"it may now be stale."
                )
            else:
                logger.info(f"[{tissue_id}] Removing the incomplete {partial_zarr_dir}")
                try:
                    shutil.rmtree(partial_zarr_dir)
                except Exception as e:
                    logger.warning(f"[{tissue_id}] Could not remove {partial_zarr_dir}: {e}")
        if tissue_set_metadata:
            logger.error(
                f"Aborting after {len(tissue_set_metadata)} completed tissue(s); writing a "
                f"manifest for those only. Re-run once the config is fixed to finish the rest."
            )
            write_manifest(output_path, tissue_set_metadata)
        else:
            logger.error("Aborting with no tissues completed.")

    for tissue_id, tissue_cfg in tissues.items():
        logger.info(f"--- Processing Tissue: {tissue_id} ---")
        data = tissue_cfg["data"]
        root_path = data["rootPath"]

        # Reuse the uuid of an existing output for this tissue so reruns (and
        # --skip-tiff-processing in particular) update in place.
        uuid = existing_uuid_for_tissue(output_path, tissue_id) or str(uuid_lib.uuid4())
        zarr_name = f"{uuid}.zarr"
        master_zarr_dir = os.path.join(output_path, zarr_name)
        logger.info(f"[{tissue_id}] -> {master_zarr_dir}")

        # ---- image ----
        if skip_tiff_processing:
            logger.info(f"[{uuid}] Skipping TIFF processing (--skip-tiff-processing).")
            os.makedirs(master_zarr_dir, exist_ok=True)
        else:
            if not process_images(uuid, tissue_cfg, output_path, zarr_name):
                # failsafe: cells/transcripts still need the master directory
                os.makedirs(master_zarr_dir, exist_ok=True)

        # ---- anndata for this tissue ----
        anndata_bundle = None
        ann_cfg = (data.get("cells") or {}).get("anndata")
        per_tissue_adata = None
        if ann_cfg:
            if ann_cfg.get("isMultiTissue"):
                adata = shared_adatas.get(ann_cfg["path"])
            else:
                ann_path = resolve_path(root_path, ann_cfg["path"])
                per_tissue_adata = load_anndata_object(ann_path)
                adata = per_tissue_adata
            if adata is not None:
                anndata_bundle = extract_tissue_anndata(adata, ann_cfg, tissue_id)
            # An AnnData was configured, so writing a zarr with no annotations
            # would be a silently wrong output. Pre-flight validation should have
            # caught this already; stop rather than publish unlabelled cells.
            if anndata_bundle is None:
                abort(
                    tissue_id,
                    "AnnData was configured but could not be used (see errors above); "
                    "stopping instead of writing a tissue with no annotations.",
                    master_zarr_dir,
                )
                return False

        # ---- cells ----
        try:
            n_cells = generate_cell_info_zarr(
                uuid, tissue_id, tissue_cfg, master_zarr_dir, anndata_bundle
            )
        except TissueConversionError as e:
            abort(
                tissue_id,
                f"{e} Stopping instead of writing a silently wrong tissue.",
                master_zarr_dir,
            )
            return False

        # release the per-tissue AnnData before moving on so only one is resident
        anndata_bundle = None
        per_tissue_adata = None

        # ---- transcripts ----
        transcripts = data.get("transcripts") or {}
        positions = transcripts.get("positions") or {}
        density = transcripts.get("density") or {}
        if positions.get("path"):
            reformat_and_update_transcripts(
                uuid,
                resolve_path(root_path, positions["path"]),
                resolve_path(root_path, density["path"]) if density.get("path") else None,
                master_zarr_dir,
                threads,
            )
        else:
            logger.warning(f"[{uuid}] No transcripts.positions configured; skipping transcripts.")

        # ---- gene panel + tissue info ----
        if data.get("genePanel"):
            try:
                shutil.copy2(
                    resolve_path(root_path, data["genePanel"]),
                    os.path.join(master_zarr_dir, "gene_panel.json"),
                )
            except Exception as e:
                logger.warning(f"[{uuid}] Failed to copy gene panel: {e}")

        write_tissue_info(master_zarr_dir, tissue_id, tissue_cfg, uuid)

        entry = build_manifest_entry(master_zarr_dir, tissue_id, tissue_cfg)
        entry["nCells"] = format_cell_count(n_cells) if n_cells else entry["nCells"]
        tissue_set_metadata[uuid] = entry

    write_manifest(output_path, tissue_set_metadata)
    logger.info("=== Pipeline Completed ===")
    return True


# ---------------------------------------------------------------------------
# self tests
# ---------------------------------------------------------------------------

def run_self_tests():
    import tempfile

    logger.info("=== Running prep_xenium_data.py Self-Tests ===")

    logger.info("Testing format_cell_count...")
    assert format_cell_count(5) == "5"
    assert format_cell_count(999) == "999"
    assert format_cell_count(1000) == "1k"
    assert format_cell_count(1500) == "1.5k"
    assert format_cell_count(12345) == "12.3k"
    assert format_cell_count(1000000) == "1M"
    assert format_cell_count(2500000) == "2.5M"
    logger.info("format_cell_count passed.")

    logger.info("Testing decode_cell_id_to_int / encode_int_to_cell_id...")
    assert decode_cell_id_to_int('ffkpbaba-1') == 1437536272
    assert encode_int_to_cell_id(1437536272, "1") == 'ffkpbaba-1'
    logger.info("cell ID coding passed.")

    logger.info("Testing strip_concat_suffix...")
    assert list(strip_concat_suffix(pd.Index(['aaab-1_0', 'aaac-1']))) == ['aaab-1', 'aaac-1']
    logger.info("strip_concat_suffix passed.")

    logger.info("Testing build_celltype_hierarchy...")
    obs = pd.DataFrame(
        {'level1': ['T-cell', 'T-cell', 'B-cell', 'B-cell'],
         'level2': ['CD4+ T', 'CD8+ T', 'Naive B', 'Memory B']},
        index=['cell1', 'cell2', 'cell3', 'cell4'],
    )
    assert build_celltype_hierarchy(obs, ['level1', 'level2']) == {
        'T-cell': {'level2': ['CD4+ T', 'CD8+ T']},
        'B-cell': {'level2': ['Naive B', 'Memory B']},
    }
    obs_col = obs.copy()
    obs_col['level2'] = ['CD4+ T', 'CD8+ T', 'CD4+ T', 'Memory B']
    try:
        build_celltype_hierarchy(obs_col, ['level1', 'level2'])
        collided = False
    except ValueError:
        collided = True
    assert collided, "Collision detection in hierarchy failed"
    assert len(build_hierarchies(obs, [['level1', 'level2'], ['level1']])) == 1
    logger.info("build_celltype_hierarchy passed.")

    logger.info("Testing resolve_path...")
    assert resolve_path("/root/tis1/", "cells.zarr.zip") == "/root/tis1/cells.zarr.zip"
    assert resolve_path("/root/tis1/", "/abs/cells.zarr.zip") == "/abs/cells.zarr.zip"
    logger.info("resolve_path passed.")

    logger.info("Testing config validation...")
    with tempfile.TemporaryDirectory() as tmp:
        root = os.path.join(tmp, "tissue1")
        os.makedirs(root)
        for name in ("cells.zarr.zip", "transcripts.parquet", "gene_panel.json"):
            open(os.path.join(root, name), 'w').close()
        labels_csv = os.path.join(root, "custom_labels.csv")
        pd.DataFrame({'cell_id': ['a-1'], 'group1': ['x'], 'group2': ['y']}).to_csv(labels_csv, index=False)

        good = {
            "outputPath": os.path.join(tmp, "out") + os.sep,
            "tissues": {
                "tissue1": {
                    "platform": "Xenium",
                    "majorLabel": "tissue1",
                    "description": "tissue1",
                    "data": {
                        "rootPath": root + os.sep,
                        "genePanel": "gene_panel.json",
                        "image": None,
                        "cells": {
                            "segmentations": "cells.zarr.zip",
                            "anndata": None,
                            "csvLabels": {
                                "custom": {
                                    "path": "custom_labels.csv",
                                    "cellIdColumn": "cell_id",
                                    "labelColumns": ["group1", "group2"],
                                    "hierarchicalCategories": [["group1", "group2"]],
                                }
                            },
                        },
                        "transcripts": {"density": None, "positions": {"path": "transcripts.parquet"}},
                        "analysis": {},
                    },
                }
            },
        }
        missing, errors = validate_config(good)
        assert not missing and not errors, f"clean config rejected: {missing} {errors}"

        # a missing path is reported, and validation keeps going to collect them all
        bad = json.loads(json.dumps(good))
        bad['tissues']['tissue1']['data']['genePanel'] = "nope.json"
        bad['tissues']['tissue1']['data']['transcripts']['positions']['path'] = "nope.parquet"
        missing, errors = validate_config(bad)
        assert len(missing) == 2, f"expected 2 missing paths, got {missing}"

        # splitObsColumn must also be in obsToKeep
        bad2 = json.loads(json.dumps(good))
        bad2['tissues']['tissue1']['data']['cells']['anndata'] = {
            "path": labels_csv,  # existing file, so only the obsToKeep rule can fail
            "isMultiTissue": True,
            "obsToKeep": ["cohort"],
            "splitObsColumn": "sample",
            "splitKey": "tissue1",
            "hierarchicalCategories": [],
            "umap": "obsm/X_umap",
        }
        missing, errors = validate_config(bad2)
        assert not missing, missing
        assert any("must also be listed in obsToKeep" in e for e in errors), errors

        # hierarchicalCategories must be a subset of labelColumns
        bad3 = json.loads(json.dumps(good))
        bad3['tissues']['tissue1']['data']['cells']['csvLabels']['custom']['hierarchicalCategories'] = [["group1", "nope"]]
        missing, errors = validate_config(bad3)
        assert any("not in labelColumns" in e for e in errors), errors

        # a CSV missing a declared column is caught up front
        bad4 = json.loads(json.dumps(good))
        bad4['tissues']['tissue1']['data']['cells']['csvLabels']['custom']['labelColumns'] = ["group1", "ghost"]
        missing, errors = validate_config(bad4)
        assert any("missing columns" in e for e in errors), errors
    logger.info("config validation passed.")

    logger.info("Testing config generation...")
    with tempfile.TemporaryDirectory() as tmp:
        for tis in ("tissue1", "tissue2"):
            d = os.path.join(tmp, tis)
            os.makedirs(os.path.join(d, "morphology_focus"))
            for name in ("cells.zarr.zip", "transcripts.zarr.zip", "transcripts.parquet", "gene_panel.json"):
                open(os.path.join(d, name), 'w').close()
            for i in range(4):
                open(os.path.join(d, "morphology_focus", f"morphology_focus_000{i}.ome.tif"), 'w').close()

        cfg_path = generate_config(tmp)
        with open(cfg_path) as f:
            cfg = json.load(f)
        assert set(cfg['tissues']) == {"tissue1", "tissue2"}, cfg['tissues'].keys()
        t1 = cfg['tissues']['tissue1']
        assert t1['majorLabel'] == 'tissue1' and t1['description'] == 'tissue1'
        assert t1['platform'] == 'Xenium'
        assert t1['data']['rootPath'] == os.path.join(tmp, 'tissue1') + os.sep
        assert t1['data']['genePanel'] == 'gene_panel.json'
        assert t1['data']['cells']['segmentations'] == 'cells.zarr.zip'
        assert t1['data']['transcripts']['positions']['path'] == 'transcripts.parquet'
        assert t1['data']['transcripts']['density']['path'] == 'transcripts.zarr.zip'
        assert list(t1['data']['image']) == LEGACY_MORPHOLOGY_CHANNEL_DEFAULTS, list(t1['data']['image'])
        assert all(img['legacyXeniumTif'] for img in t1['data']['image'].values())
        assert t1['data']['image']['Dapi']['path'] == os.path.join('morphology_focus', 'morphology_focus_0000.ome.tif')
        assert cfg['outputPath'] == os.path.join(tmp, DEFAULT_OUTPUT_DIRNAME) + os.sep
        # the generated config must pass validation as-is
        missing, errors = validate_config(cfg)
        assert not missing and not errors, f"generated config failed validation: {missing} {errors}"
    logger.info("config generation passed.")

    logger.info("Testing GeoJSON readers...")
    with tempfile.TemporaryDirectory() as tmp:
        cells_geojson = os.path.join(tmp, "cells.geojson")
        with open(cells_geojson, 'w') as f:
            json.dump({
                "type": "FeatureCollection",
                "features": [
                    {"type": "Feature", "properties": {"cell_id": "aaab-1"},
                     "geometry": {"type": "Polygon",
                                  "coordinates": [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]]}},
                    {"type": "Feature", "properties": {"cell_id": "aaac-1"},
                     "geometry": {"type": "Polygon",
                                  "coordinates": [[[2, 2], [3, 2], [3, 3], [2, 3], [2.5, 2.5], [2, 2]]]}},
                ],
            }, f)
        verts, ids = read_polygons_from_geojson(cells_geojson)
        assert verts.shape == (2, 5, 2), verts.shape          # padded to the largest ring
        assert ids == ["aaab-1", "aaac-1"], ids
        assert np.allclose(verts[0, 4], verts[0, 3])           # padding repeats the last vertex

        tx_geojson = os.path.join(tmp, "transcripts.geojson")
        with open(tx_geojson, 'w') as f:
            json.dump({
                "type": "FeatureCollection",
                "features": [
                    {"type": "Feature", "properties": {"feature_name": "GeneA", "qv": 39.5},
                     "geometry": {"type": "Point", "coordinates": [1.5, 2.5]}},
                    {"type": "Feature", "properties": {"gene": "GeneB"},
                     "geometry": {"type": "Point", "coordinates": [3.0, 4.0]}},
                ],
            }, f)
        df = read_transcripts_from_geojson(tx_geojson)
        assert list(df.columns) == ['feature_name', 'x_location', 'y_location', 'qv'], list(df.columns)
        assert df.shape == (2, 4) and df['feature_name'].tolist() == ['GeneA', 'GeneB']
    logger.info("GeoJSON readers passed.")

    logger.info("Testing alignment matrix handling...")
    with tempfile.TemporaryDirectory() as tmp:
        mat_path = os.path.join(tmp, "alignment.csv")
        with open(mat_path, 'w') as f:
            f.write("1,0,2\n0,1,1\n0,0,1\n")   # shift +2 x, +1 y
        m = read_alignment_matrix(mat_path)
        assert m is not None and m.shape == (3, 3)
        src = np.zeros((1, 4, 4), dtype=np.float32)
        src[0, 0, 0] = 5.0
        out = apply_alignment(src, m, (4, 4))
        assert out.shape == (1, 4, 4)
        assert out[0, 1, 2] == 5.0, out[0]
    logger.info("alignment matrix handling passed.")

    logger.info("Testing umap pointer resolution...")
    adata_t = sc.AnnData(X=np.zeros((3, 1), dtype=np.float32))
    adata_t.obsm['X_umap'] = np.arange(6, dtype=np.float32).reshape(3, 2)
    assert _get_umap(adata_t, 'obsm/X_umap').shape == (3, 2)
    assert _get_umap(adata_t, 'X_umap').shape == (3, 2)
    assert _get_umap(adata_t, None) is None
    assert _get_umap(adata_t, 'obsm/nope') is None
    logger.info("umap pointer resolution passed.")

    logger.info("Testing multi-tissue AnnData split...")
    obs = pd.DataFrame(
        {
            'sample': ['tissue1', 'tissue1', 'tissue2'],
            'cohort': ['c1', 'c1', 'c2'],
            'age': [30, 40, 50],
        },
        index=['aaab-1_0', 'aaac-1_0', 'aaad-1_1'],
    )
    adata_multi = sc.AnnData(X=np.ones((3, 2), dtype=np.float32), obs=obs)
    adata_multi.obsm['X_umap'] = np.arange(6, dtype=np.float32).reshape(3, 2)
    bundle = extract_tissue_anndata(
        adata_multi,
        {"isMultiTissue": True, "obsToKeep": ["sample", "cohort", "age"],
         "splitObsColumn": "sample", "splitKey": "tissue1", "umap": "obsm/X_umap"},
        "tissue1",
    )
    assert bundle is not None
    obs_out, umap_out, subset = bundle
    assert list(obs_out.index) == ['aaab-1', 'aaac-1'], list(obs_out.index)
    assert 'sample' not in obs_out.columns and set(obs_out.columns) == {'cohort', 'age'}
    assert umap_out.shape == (2, 2) and subset.n_obs == 2

    # single-tissue AnnData keeps every obsToKeep column and needs no split key
    bundle_single = extract_tissue_anndata(
        adata_multi, {"isMultiTissue": False, "obsToKeep": ["cohort"], "umap": None}, "tissue1"
    )
    assert bundle_single is not None and list(bundle_single[0].columns) == ['cohort']
    assert bundle_single[1] is None and bundle_single[2].n_obs == 3

    # a split key matching nothing is an explicit failure, not silent empty output
    assert extract_tissue_anndata(
        adata_multi,
        {"isMultiTissue": True, "obsToKeep": ["sample"], "splitObsColumn": "sample",
         "splitKey": "ghost", "umap": None},
        "ghost",
    ) is None
    logger.info("multi-tissue AnnData split passed.")

    logger.info("Testing expression alignment...")
    src = sc.AnnData(
        X=np.array([[1.5, 2.5], [3.5, 4.5]], dtype=np.float32),
        obs=pd.DataFrame(index=['aaab-1_0', 'aaac-1_0']),
        var=pd.DataFrame(index=['GeneA', 'GeneB']),
    )
    X, genes = _expression_for_barcodes("t", src, ['aaac-1', 'ghost-1', 'aaab-1'], normalize=False)
    assert genes == ['GeneA', 'GeneB']
    assert X.shape == (3, 2)
    assert np.allclose(X[0], [3.5, 4.5]) and np.allclose(X[1], [0, 0]) and np.allclose(X[2], [1.5, 2.5])
    logger.info("expression alignment passed.")

    logger.info("Testing CSV label loading...")
    with tempfile.TemporaryDirectory() as tmp:
        p1 = os.path.join(tmp, "labels1.csv")
        pd.DataFrame({
            'cell_id': ['aaab-1', 'aaac-1'],
            'group1': ['A', 'B'],
            'group2': ['A1', 'B1'],
            'extra': [1, 2],
        }).to_csv(p1, index=False)
        p2 = os.path.join(tmp, "labels2.csv")
        pd.DataFrame({'barcode': ['aaab-1'], 'group1': ['Z']}).to_csv(p2, index=False)

        frames, columns, groupings = load_csv_label_frames("t", tmp + os.sep, {
            "first": {"path": "labels1.csv", "cellIdColumn": "cell_id",
                      "labelColumns": ["group1", "group2"],
                      "hierarchicalCategories": [["group1", "group2"]]},
            "second": {"path": "labels2.csv", "cellIdColumn": "barcode",
                       "labelColumns": ["group1"]},
        })
        assert len(frames) == 2
        # 'extra' was not declared, so it is not carried through
        assert columns == ['group1', 'group2', 'second_group1'], columns
        assert groupings == [['group1', 'group2']], groupings
        assert list(frames[1].columns) == ['second_group1']
    logger.info("CSV label loading passed.")

    logger.info("Testing nullable-dtype obs handling...")
    obs_na = pd.DataFrame(
        {
            'age': pd.array([30, None], dtype='Int64'),
            'flag': pd.array([True, None], dtype='boolean'),
            'label': pd.Categorical(['A', None]),
            'note': ['x', None],
        },
        index=['aaab-1', 'aaac-1'],
    )
    adata_na = sc.AnnData(X=np.zeros((2, 1), dtype=np.float32), obs=obs_na)
    obs_fixed, _, _ = extract_tissue_anndata(
        adata_na,
        {"isMultiTissue": False, "obsToKeep": ['age', 'flag', 'label', 'note'], "umap": None},
        "t",
    )
    # numeric/boolean columns stay numeric with NaN; categorical/object get the label
    assert np.isnan(obs_fixed['age'].iloc[1]), obs_fixed['age']
    assert np.isnan(obs_fixed['flag'].iloc[1]), obs_fixed['flag']
    assert obs_fixed['label'].iloc[1] == 'Unassigned'
    assert obs_fixed['note'].iloc[1] == 'Unassigned'
    logger.info("nullable-dtype obs handling passed.")

    logger.info("Testing CSV/AnnData column collision namespacing...")
    with tempfile.TemporaryDirectory() as tmp:
        p = os.path.join(tmp, "labels.csv")
        pd.DataFrame({'cell_id': ['aaab-1'], 'level1': ['FromCSV']}).to_csv(p, index=False)
        frames, columns, _ = load_csv_label_frames(
            "t", tmp + os.sep,
            {"lab": {"path": "labels.csv", "cellIdColumn": "cell_id", "labelColumns": ["level1"]}},
            reserved_columns=['level1', 'level2'],
        )
        # an AnnData obs column of the same name must not be overwritten
        assert columns == ['lab_level1'], columns
        assert list(frames[0].columns) == ['lab_level1']
    logger.info("CSV/AnnData column collision namespacing passed.")

    logger.info("Testing config-key channel naming...")
    assert channel_names_for_entry("Dapi", 1) == ["Dapi"]
    assert channel_names_for_entry("Brightfield", 3) == ["Brightfield 0", "Brightfield 1", "Brightfield 2"]
    logger.info("config-key channel naming passed.")

    logger.info("Testing aligned output shape...")
    shift = np.array([[1, 0, 10], [0, 1, 5], [0, 0, 1]], dtype=np.float64)
    # a shifted source that would fall off the reference grid grows the canvas
    assert aligned_output_shape(shift, (100, 100), (100, 100)) == (105, 110)
    # and a source that stays inside it leaves the reference grid alone
    assert aligned_output_shape(np.eye(3), (50, 50), (100, 100)) == (100, 100)
    logger.info("aligned output shape passed.")

    logger.info("Testing TIFF height/width probing...")
    with tempfile.TemporaryDirectory() as tmp:
        # planar single-channel
        gray = os.path.join(tmp, "gray.ome.tif")
        tifffile.imwrite(gray, np.zeros((200, 300), dtype=np.uint16), ome=True)
        assert _tiff_yx_shape(gray) == (200, 300), _tiff_yx_shape(gray)
        # channel-first multi-channel
        cyx = os.path.join(tmp, "cyx.ome.tif")
        tifffile.imwrite(cyx, np.zeros((4, 200, 300), dtype=np.uint16), ome=True,
                         photometric='minisblack', metadata={'axes': 'CYX'})
        assert _tiff_yx_shape(cyx) == (200, 300), _tiff_yx_shape(cyx)
        # interleaved RGB: the samples axis must NOT be mistaken for width
        rgb = os.path.join(tmp, "rgb.ome.tif")
        tifffile.imwrite(rgb, np.zeros((200, 300, 3), dtype=np.uint8), photometric='rgb')
        assert _tiff_yx_shape(rgb) == (200, 300), _tiff_yx_shape(rgb)
        assert _tiff_yx_shape(os.path.join(tmp, "missing.tif")) is None
    logger.info("TIFF height/width probing passed.")

    logger.info("Testing AnnData content validation...")
    with tempfile.TemporaryDirectory() as tmp:
        obs = pd.DataFrame(
            {'sample': ['tissue1', 'tissue2'], 'cohort': ['c1', 'c2']},
            index=['aaab-1', 'aaac-1'],
        )
        shared = sc.AnnData(X=np.zeros((2, 1), dtype=np.float32), obs=obs)
        shared.obsm['X_umap'] = np.zeros((2, 2), dtype=np.float32)
        h5 = os.path.join(tmp, "multi.h5ad")
        shared.write_h5ad(h5)

        def cfg_for(**over):
            ann = {"path": h5, "isMultiTissue": True, "obsToKeep": ["sample", "cohort"],
                   "splitObsColumn": "sample", "splitKey": "tissue1", "umap": "obsm/X_umap"}
            ann.update(over)
            return {"tissues": {"tissue1": {"data": {"rootPath": tmp + os.sep,
                                                     "cells": {"anndata": ann}}}}}

        assert _validate_anndata_contents(cfg_for(), {h5: shared}) == []
        # a typo'd splitKey is caught before any conversion, not hours in
        errs = _validate_anndata_contents(cfg_for(splitKey="ghost"), {h5: shared})
        assert any("matches no cells" in e for e in errs), errs
        errs = _validate_anndata_contents(cfg_for(splitObsColumn="nope"), {h5: shared})
        assert any("is not an obs column" in e for e in errs), errs
        errs = _validate_anndata_contents(cfg_for(obsToKeep=["sample", "ghost"]), {h5: shared})
        assert any("are not in obs" in e for e in errs), errs
        errs = _validate_anndata_contents(cfg_for(umap="obsm/ghost"), {h5: shared})
        assert any("is not in obsm" in e for e in errs), errs

        # the per-tissue (single-AnnData) branch reads obs in backed mode
        single = {"tissues": {"tissue1": {"data": {"rootPath": tmp + os.sep, "cells": {
            "anndata": {"path": "multi.h5ad", "isMultiTissue": False,
                        "obsToKeep": ["ghost"], "umap": None}}}}}}
        errs = _validate_anndata_contents(single, {})
        assert any("are not in obs" in e for e in errs), errs
    logger.info("AnnData content validation passed.")

    logger.info("Testing tissue info round-trip / uuid reuse...")
    with tempfile.TemporaryDirectory() as tmp:
        zdir = os.path.join(tmp, "abc-123.zarr")
        os.makedirs(zdir)
        write_tissue_info(zdir, "tissue1", {"majorLabel": "T1", "description": "d", "platform": "Xenium"}, "abc-123")
        assert read_tissue_info(zdir)["tissueId"] == "tissue1"
        assert existing_uuid_for_tissue(tmp, "tissue1") == "abc-123"
        assert existing_uuid_for_tissue(tmp, "tissue2") is None
        entry = build_manifest_entry(zdir, "tissue1", {"majorLabel": "T1", "description": "d", "platform": "Xenium"})
        assert entry["majorLabel"] == "T1" and entry["nCells"] == "0"
        assert entry["filterableMetadata"]["platform"] == "Xenium"
    logger.info("tissue info round-trip passed.")

    logger.info("=== All Self-Tests Passed Successfully ===")


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def main():
    parser = argparse.ArgumentParser(
        description="Spatial Transcriptomics (Xenium) Data Prep CLI",
        formatter_class=argparse.RawTextHelpFormatter,
    )
    parser.add_argument(
        "-d", "--data-directory", required=False,
        help="directory holding one subdirectory of Xenium output per tissue; used with --generate-config",
    )
    parser.add_argument(
        "--generate-config", action='store_true', required=False,
        help=f"scan --data-directory and write a starting {DEFAULT_CONFIG_NAME} at its root, then exit",
    )
    parser.add_argument(
        "-c", "--config", required=False,
        help="path to the conversion config JSON",
    )
    parser.add_argument(
        "--skip-tiff-processing", action='store_true', required=False,
        help="skip image -> OME-Zarr conversion; use when the images have already been processed",
    )
    parser.add_argument(
        "--manifest", action='store_true', required=False,
        help=f"regenerate ONLY {MANIFEST_NAME} from the config's outputPath (no data conversion) and exit",
    )
    parser.add_argument(
        "--threads", type=int, default=8, required=False,
        help="worker threads used for the transcripts conversion (default: 8)",
    )
    parser.add_argument("--test", action='store_true', required=False, help="Run self-tests and exit")

    args = parser.parse_args()

    if args.test:
        run_self_tests()
        return 0

    if args.generate_config:
        if not args.data_directory:
            logger.error("--generate-config requires -d/--data-directory.")
            return 2
        return 0 if generate_config(args.data_directory, args.config) else 1

    if not args.config:
        logger.error(
            "Provide --config <config.json> to convert, or "
            "-d <data_directory> --generate-config to create one."
        )
        return 2

    # --manifest reads only the already-processed outputPath, so it doesn't
    # re-validate the raw input paths.
    config = load_config(args.config, validate_paths=not args.manifest)
    if config is None:
        return 1

    if args.manifest:
        return 0 if generate_manifest_only(config) else 1

    if needs_bioformats(config, args.skip_tiff_processing) and not check_bioformats_available():
        return 1

    return 0 if run_conversion(config, args.skip_tiff_processing, args.threads) else 1


if __name__ == "__main__":
    assert decode_cell_id_to_int('ffkpbaba-1') == 1437536272, '''
    decode_cell_id_to_int() has changed and fails test.
    See https://www.10xgenomics.com/support/software/xenium-onboard-analysis/latest/advanced/xoa-output-zarr#cellID
    '''
    assert encode_int_to_cell_id(1437536272, 1) == 'ffkpbaba-1', '''
    encode_int_to_cell_id() has changed and fails test.
    See https://www.10xgenomics.com/support/software/xenium-onboard-analysis/latest/advanced/xoa-output-zarr#cellID
    '''
    # a non-zero exit is what tells a pipeline/container the run failed, so
    # callers never mistake an aborted conversion for a finished one
    sys.exit(main() or 0)
