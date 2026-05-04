#!/usr/bin/env python3

"""
Usage:

Targeted mode (run specific steps via explicit files):
python prep_xenium_data.py -o /path/to/output/dir --cells /path/to/cells.zarr.zip
python prep_xenium_data.py -o /path/to/output/dir --transcripts /path/to/transcripts.parquet

Local directory mode (auto-discovers inputs):
python prep_xenium_data.py -d /path/to/input -o /path/to/output

Hisepy UUID mode (single zipped directory):
python prep_xenium_data.py -u SINGLE_UUID_STRING -o /path/to/output
"""

import os
import glob
import json
import random
import zarr
import shutil
import logging
import argparse
import requests
import subprocess
import tempfile
import numpy as np
import pandas as pd
import scanpy as sc
import numcodecs
import scipy.sparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import tifffile
import xml.etree.ElementTree as ET
from ome_types import from_xml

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


def decode_cell_id_to_int(cell_id_str: str) -> int:
    """
    Decodes a Xenium-style cell ID string of the form 'abcdefgh-1'
    back into the original cell ID prefix as an integer.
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
    """
    Encodes an integer back into a Xenium-style cell ID string 
    of the form 'abcdefgh-1'.
    """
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


def add_new_labels_to_cells_zarr(out_dir: str, label_args: list):
    """Adds dynamically provided labels to an existing cell_info.zarr."""
    p = Path(out_dir) / "cell_info.zarr"
    if not p.exists():
        logger.error(f"Cannot add labels. {p} does not exist.")
        return
        
    cz = zarr.open(p)
    current_options = cz.attrs.get('annotation_dropdown_options', [])

    for label_arg in label_args:
        parts = label_arg.split('=', 1)
        if len(parts) != 2:
            logger.error(f"Invalid label format: '{label_arg}'. Expected format is PATH=BARCODE_COL. Skipping.")
            continue
            
        path, barcode_col = parts
        
        if not os.path.exists(path):
            logger.error(f"Label file not found: {path}. Skipping.")
            continue
            
        logger.info(f"Loading custom labels from {path}")

        df = pd.read_csv(path, dtype=str)
        
        if barcode_col not in df.columns:
            logger.error(f"Label file {path} must contain a '{barcode_col}' column. Skipping.")
            continue

        label_cols = [col for col in df.columns if col != barcode_col]
        if not label_cols:
            logger.warning(f"No additional label columns found in {path} besides '{barcode_col}'. Skipping.")
            continue

        existing_decoded_ids = cz['obs'].cell_id[:]
        id_to_index = {cell_id: idx for idx, cell_id in enumerate(existing_decoded_ids)}
        encoded_ids_to_add = df[barcode_col].tolist()

        for label_col in label_cols:
            obs_name = label_col.strip()
            if ' ' in obs_name:
                logger.warning(f"Label column '{label_col}' contains spaces. Replacing with underscores.")
                obs_name = obs_name.replace(' ', '_')

            sorted_labels_to_add = ['Unknown'] * len(existing_decoded_ids)
            labels_to_add = df[label_col].tolist() 
            
            unmatched_new_ids_count = 0
            for encoded_id, label in zip(encoded_ids_to_add, labels_to_add):
                decoded_id = decode_cell_id_to_int(encoded_id)
                if decoded_id in id_to_index:
                    target_idx = id_to_index[decoded_id]
                    sorted_labels_to_add[target_idx] = "Unknown" if pd.isna(label) else str(label)
                else:
                    unmatched_new_ids_count += 1
                    
            if unmatched_new_ids_count > 0:
                logger.info(f'WARNING: {unmatched_new_ids_count} cell IDs from the CSV could not be matched for label "{obs_name}".')
                
            if obs_name in cz['obs']:
                logger.info(f"Overwriting existing group '{obs_name}' in Zarr.")
                del cz['obs'][obs_name]
                
            new_group = cz['obs'].create_group(obs_name)
            categories, codes = np.unique(sorted_labels_to_add, return_inverse=True)
            codes_uint8 = codes.astype(np.uint8)
            new_group.create_dataset('codes', data=codes_uint8, chunks=(100000,))
            new_group.attrs['categories'] = categories.tolist()
            
            if obs_name not in current_options:
                current_options.append(obs_name)
    
    cz.attrs['annotation_dropdown_options'] = current_options


def download_interaction_data(target_dir: str):
    """Downloads CellPhoneDB interaction input csv."""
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
    
    for i, num in enumerate(zarr_ids):
        zarr_num = num[0]
        dataset = num[1]
        zarr_str = encode_int_to_cell_id(zarr_num, dataset)
        
        label = id_to_lab_hash.get(zarr_str)
        
        if label is not None:
            output_labels.append(label)
        else:
            if i not in indices_to_drop:
                indices_to_drop.append(i)

    return output_labels, indices_to_drop
    

def build_celltype_hierarchy(data_obj: sc.AnnData, level_cols: list[str]) -> dict:
    if not all(col in data_obj.obs.columns for col in level_cols):
        raise ValueError("Some level columns are missing in obs")
      
    hierarchy = {}
    level1_labels = data_obj.obs[level_cols[0]].unique()
      
    for parent in level1_labels:
        hierarchy[parent] = {}
        idx = data_obj.obs[level_cols[0]] == parent
        sub_obs = data_obj.obs[idx]
          
        for level in level_cols[1:]:
            labels = sub_obs[level].unique()
            labels = [l for l in labels if l is not None and not pd.isna(l)]
              
            for l in labels:
                for other_parent in hierarchy:
                    if other_parent == parent:
                        continue
                    if level in hierarchy[other_parent] and l in hierarchy[other_parent][level]:
                        raise ValueError(
                            f"Collision: '{l}' in {level} appears under multiple parents"
                        )
              
            hierarchy[parent][level] = list(labels)
      
    return hierarchy
    

def generate_cell_info_zarr(cells_zarr_path: str, target_dir: str, label_arg: str = None, hierarchy_levels: list | None = None) -> None:
    """Generates cell_info.zarr from explicit source files, applying custom labels."""
    logger.info("Generating cell_info.zarr...")
    out_zarr_path = os.path.join(target_dir, "cell_info.zarr")
    
    if not cells_zarr_path or not os.path.exists(cells_zarr_path):
        logger.error(f"Missing {cells_zarr_path}. Cannot generate cell_info.zarr.")
        return

    cell_id_to_lab_hash = {}
    annotation_options = []
    indices_to_drop = []


    logger.info(f"Extracting cell boundaries from {cells_zarr_path}")
    z_cells = zarr.open(cells_zarr_path, mode='r')
    
    if 'polygon_set_display_names' in z_cells.attrs and 'Cell boundaries' in z_cells.attrs['polygon_set_display_names']:
        cell_seg_index = z_cells.attrs['polygon_set_display_names'].index('Cell boundaries')
    else:
        cell_seg_index = 1 if len(z_cells.polygon_sets) > 1 else 0
        
    cell_boundaries_data = z_cells.polygon_sets[cell_seg_index].vertices[:]

    if 'cell_id' in z_cells:
        zarr_cell_ids = z_cells['cell_id'][:]


    if label_arg:
        if '=' not in label_arg:
            logger.error(f"Invalid label format: '{label_arg}'. Expected format is PATH=BARCODE_COL_NAME. Skipping.")
            
        path, barcode_col = label_arg.split('=', 1)
            
        if not os.path.exists(path):
            logger.error(f"Label file not found: {path}. Skipping.")
            
        logger.info(f"Loading custom labels from {path}")

        df = pd.read_csv(path)
        
        if barcode_col not in df.columns:
            logger.error(f"Label file {path} must contain {barcode_col} column. Skipping.")

        labels_to_add = [col for col in df.columns if col != barcode_col]

        # initialize anndata
        n_cells = df.shape[0]
        adata = sc.AnnData(X=scipy.sparse.csr_matrix((n_cells, 1), dtype=np.float32))
        adata.obs.index = df[barcode_col]
        # adata.obs['cell_id'] = df[barcode_col]      

        # iterate over cols and add labels to zarr
        for label_col in labels_to_add:
            if label_col == 'Unnamed: 0':
                continue

            cell_id_to_lab_hash[label_col] = df.set_index(barcode_col)[label_col].to_dict()

            # match up barcodes in data with barcodes from csv. 
            matched_lab_labels, indices_to_drop = match_cell_labs_based_on_id(
                cell_id_to_lab_hash[label_col], label_col, zarr_cell_ids, indices_to_drop)

            # if ints, likely clusters
            print(matched_lab_labels[0], type(matched_lab_labels[0]))
            if isinstance(matched_lab_labels[0], int):
                str_convert = [str(i) for i in matched_lab_labels]
                matched_lab_labels = str_convert

            # save binning code for now, but skip to test out performance of default plotting of scalars
            # elif not isinstance(matched_lab_labels[0], str): # could be float, np16/32/64 float, etc.
            #     arr = np.array(matched_lab_labels)
            #     max_val = np.max(arr)
            #     min_val = 0

            #     # min-max feature scaling for plotting as layers
            #     binned_values = np.round(((arr - np.min(arr)) / (np.max(arr) - np.min(arr))) * 10).astype(np.int8)
            #     matched_lab_labels = binned_values # keep as ints 

                # need to store min/max value somewhere the app can access...
                # also need a color map for this
            
            # add to anndata and update metadata for zarr
            adata.obs[label_col] = matched_lab_labels
            annotation_options.append(label_col)

    adata.obs['None'] = 'All cells'
    adata.obs['None'] = adata.obs['None'].astype('category')
        
    polygon_offset = int(cell_boundaries_data[0].shape[0])
    adata.uns['polygon_offset'] = polygon_offset

    trimmed_cell_boundaries_data = np.delete(cell_boundaries_data, indices_to_drop, axis=0)
    adata.uns['polygon_vertices'] = trimmed_cell_boundaries_data.flatten()
    
    n_unique_obs = [len(pd.unique(adata.obs[obs])) for obs in adata.obs.columns.tolist()]

    if os.path.exists(out_zarr_path):
        logger.info(f"Removing existing {out_zarr_path} to write updated Zarr.")
        shutil.rmtree(out_zarr_path)

    logger.info(f"Writing anndata to {os.path.basename(out_zarr_path)}")
    adata.write_zarr(out_zarr_path, chunks=(adata.shape[0], 5))

    z_out = zarr.open(out_zarr_path, mode='a')
    logger.info("Copying root attributes from cells.zarr.zip to cell_info.zarr...")
    z_out.attrs.update(z_cells.attrs)
    
    z_out.attrs['polygon_offset'] = polygon_offset
    z_out.attrs['obs_groups'] = adata.obs.columns.tolist()
    z_out.attrs['n_unique_obs'] = n_unique_obs
    z_out.attrs['annotation_dropdown_options'] = ['None'] + annotation_options

    for obs in z_out.attrs['obs_groups']:
        try:
            cats = z_out.obs[obs].categories[:]
            z_out.obs[obs].attrs['categories'] = cats.tolist()
        except AttributeError:
            pass 

    # generate cell type hierarchy
    if hierarchy_levels:
        celltype_hierarchy = build_celltype_hierarchy(adata, hierarchy_levels)
        z_out.attrs['celltype_hierarchy'] = {'celltype_hierarchy_levels': hierarchy_levels, 'keys': celltype_hierarchy}
    else:
        z_out.attrs['celltype_hierarchy'] = {'celltype_hierarchy_levels': [], 'keys': {}}
    
    logger.info("Successfully generated cell_info.zarr")


def process_gene_worker(gene_idx, pos_data, qv_data, positions_group, q_scores_group, compressor):
    """Worker function to write a single gene's dataset arrays to Zarr."""
    positions_group.create_dataset(str(gene_idx), data=pos_data, chunks=True, compressor=compressor)
    q_scores_group.create_dataset(str(gene_idx), data=qv_data, chunks=True, compressor=compressor)


def reformat_and_update_transcripts(transcripts_parquet: str, transcripts_zarr_zip: str, target_dir: str, max_workers: int = 8):
    """Transforms explicit transcripts.parquet to a highly optimized Zarr format."""
    transcripts_transformed = os.path.join(target_dir, "transformed_transcripts.zarr")

    if not transcripts_parquet or not os.path.exists(transcripts_parquet):
        logger.warning(f"Original transcripts not found at {transcripts_parquet}. Skipping formatting.")
        return

    logger.info("Starting transcripts transformation from Parquet (Parallelized)...")

    if os.path.exists(transcripts_transformed):
        logger.info(f"Removing existing {transcripts_transformed} to overwrite.")
        shutil.rmtree(transcripts_transformed)

    store = zarr.DirectoryStore(transcripts_transformed)
    zarr_root = zarr.group(store=store, overwrite=True)
    positions_group = zarr_root.create_group('positions')
    q_scores_group = zarr_root.create_group('q_scores')

    logger.info("Reading transcripts.parquet...")
    df = pd.read_parquet(transcripts_parquet, columns=['feature_name', 'x_location', 'y_location', 'qv'])

    all_genes = sorted(df['feature_name'].dropna().unique().tolist())
    gene_names = [g for g in all_genes if not (g.lower().startswith('negcontrol') or g.lower().startswith('unassignedcodeword'))]
    num_genes = len(gene_names)

    logger.info(f"Found {num_genes} valid target genes. Grouping coordinates and Q-scores...")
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
                logger.info(f"Created optimized zarr datasets for {processed_count}/{num_genes} genes")

    logger.info("Appending gene annotations to transformed_transcripts.zarr...")
    positions_group.attrs.update({
        'gene_names': gene_names, 
        'info': 'z.positions[i] contains flat array of x,y transcript coordinates, where i is the index of a gene in z.positions.attrs["gene_name"]'
    })
    q_scores_group.attrs.update({'gene_names': gene_names})

    if transcripts_zarr_zip and os.path.exists(transcripts_zarr_zip):
        logger.info(f"Copying root attributes from {transcripts_zarr_zip} to transformed_transcripts.zarr...")
        try:
            tz = zarr.open(transcripts_zarr_zip, mode='r')
            zarr_root.attrs.update(tz.attrs)
            zarr_root.attrs["number_genes"] = num_genes

            if 'density' in tz and 'gene' in tz['density']:
                if 'density' not in zarr_root:
                    zarr_root.create_group('density')
                zarr.copy(tz['density/gene'], zarr_root['density'], name='gene', if_exists='replace')
                logger.info("Successfully copied 'density/gene'.")
        except Exception as e:
            logger.error(f"Failed to copy from {transcripts_zarr_zip}: {e}")
    else:
        logger.warning(f"Could not find transcripts_zarr_zip to copy root attributes.")

    logger.info("Transcripts transformation completed successfully.")


def convert_ome_tiff(source_file_path: str, target_dir: str):
    """Converts a specific OME-TIFF file and extracts channel metadata to target_dir."""
    if not source_file_path or not os.path.exists(source_file_path):
        logger.error(f"OME-TIFF source path missing or not found: {source_file_path}")
        return

    DEFAULT_COLORS = [[0, 26, 255], [7, 245, 59], [252, 3, 198], [255, 255, 0]]

    def resolve_color(color_name):
        cmap = {
            "blue": [0, 0, 255], "red": [255, 0, 0], "green": [0, 255, 0],
            "yellow": [255, 255, 0], "cyan": [0, 255, 255], "magenta": [255, 0, 255],
            "white": [255, 255, 255], "orange": [255, 165, 0], "purple": [128, 0, 128],
            "pink": [255, 192, 203], "gray": [128, 128, 128],
            "dapi": [0, 26, 255], "fitc": [7, 245, 59], "tritc": [252, 3, 198]
        }
        if color_name:
            c = str(color_name).lower().strip()
            for k, v in cmap.items():
                if k in c: return v
        return None

    target_file = os.path.basename(source_file_path)
    logger.info(f"Extracting channel metadata from {target_file}...")
    
    try:
        with tifffile.TiffFile(source_file_path) as tif:
            ome_xml_data = tif.ome_metadata
        
        if ome_xml_data:
            root = ET.fromstring(ome_xml_data)
            namespace = {'ome': 'http://www.openmicroscopy.org/Schemas/OME/2016-06'}
            pixels_elem = root.find('.//ome:Pixels', namespace)
            
            size_as_float = 1.0
            if pixels_elem is not None:
                physical_size_x = pixels_elem.get('PhysicalSizeX')
                if physical_size_x:
                    try: size_as_float = float(physical_size_x) 
                    except ValueError: pass
    
            ome = from_xml(ome_xml_data)
            channels_info = []
            
            if ome.images and ome.images[0].pixels.channels:
                for idx, channel in enumerate(ome.images[0].pixels.channels):
                    channel_kv = {}
                    if hasattr(ome, 'structured_annotations') and ome.structured_annotations:
                        for ref in getattr(channel, 'annotation_refs', []):
                            for ann in ome.structured_annotations:
                                if getattr(ann, 'id', None) == ref.id:
                                    val = getattr(ann, 'value', None)
                                    if hasattr(val, 'm'):
                                        for m_item in val.m: channel_kv[m_item.k] = m_item.value
                                    elif isinstance(val, dict):
                                        channel_kv.update(val)
                                        
                    channel_elem = root.find(f'.//ome:Channel[@ID="{channel.id}"]', namespace)
                    if channel_elem is not None:
                        channel_kv.update(channel_elem.attrib)
                        for child in channel_elem.iter():
                            k, v = child.attrib.get('Key'), child.attrib.get('Value')
                            if k and v: channel_kv[k] = v
                            tag_name = child.tag.split('}')[-1]
                            if child.text and child.text.strip(): channel_kv[tag_name] = child.text.strip()

                    long_name = channel_kv.get("Long name", "")
                    purpose = channel_kv.get("Purpose", "")
                    final_channel_name = f"{long_name}: {purpose}" if long_name and purpose else (long_name or purpose or channel.name or f"Channel_{idx}")

                    def safe_int(key, default_val):
                        val = channel_kv.get(key)
                        if val is not None:
                            try: return int(float(val))
                            except (ValueError, TypeError): pass
                        return default_val

                    c_min, c_max = safe_int("Observed min", 0), safe_int("Observed max", 40000)
                    c_default_lower, c_default_upper = safe_int("Suggested LUT min", 15000), safe_int("Suggested LUT max", 33000)

                    mapped_color = resolve_color(channel_kv.get("Channel", ""))
                    if mapped_color: channel_color = mapped_color
                    elif idx < len(DEFAULT_COLORS): channel_color = DEFAULT_COLORS[idx]
                    else: channel_color = [random.randint(0, 255), random.randint(0, 255), random.randint(0, 255)]

                    channels_info.append({
                        "channel_number": idx, "channel_name": final_channel_name, "color": channel_color,
                        "contrast": {"min": c_min, "max": c_max, "defaultLower": c_default_lower, "defaultUpper": c_default_upper}
                    })
            
            config_path = os.path.join(target_dir, "tiff_config.json")
            with open(config_path, "w") as config_file:
                json.dump({"physical_size_x": size_as_float, "channels": channels_info}, config_file, indent=4)
            logger.info(f"Successfully wrote channel metadata to {config_path}")
        else:
            logger.warning(f"No OME-XML metadata found in {target_file}.")
            
    except Exception as e:
        logger.error(f"Failed to extract OME-TIFF metadata: {e}")

    logger.info(f"Starting OME-TIFF conversion with bioformats on {target_file}...")

    # Initialize conda environment and execute bioformats commands
    bash_script = f"""
    cd "{target_dir}"
    eval "$(conda shell.bash hook)"
    
    echo "Running bioformats2raw..."
    bioformats2raw "{source_file_path}" morphology_focus_bioformats.zarr --max-workers 8 --tile_width 512 --tile_height 512 -p
    
    echo "Running raw2ometiff..."
    raw2ometiff morphology_focus_bioformats.zarr morphology_focus_bioformats.ome.tif --compression zlib -p
    """

    try:
        subprocess.run(bash_script, shell=True, check=True, executable='/bin/bash')
        logger.info("OME-TIFF conversion completed successfully.")
    except subprocess.CalledProcessError as e:
        logger.error(f"OME-TIFF conversion script failed with exit code {e.returncode}.")


def cleanup_intermediate_files(target_dir: str):
    """Deletes intermediary files generated strictly inside the output directory."""
    logger.info("Cleaning up intermediate zarr from bioformats...")
    
    targets = [
        "morphology_focus_bioformats.zarr",
    ]
    
    for item in set(targets):
        target_path = os.path.join(target_dir, item)
        if os.path.exists(target_path):
            try:
                if os.path.isdir(target_path):
                    shutil.rmtree(target_path)
                else:
                    os.remove(target_path)
                logger.info(f"Deleted: {item}")
            except Exception as e:
                logger.warning(f"Failed to delete {item}: {e}")


def run_pipeline(args, base_dir=None):
    """Coordinates which tasks to run based on the files provided."""
    logger.info(f"Preparing pipeline deployment to: {args.output_dir}")
    os.makedirs(args.output_dir, exist_ok=True)

    def find_file(base, pattern):
        if not base or not os.path.exists(base): return None
        matches = glob.glob(os.path.join(base, "**", pattern), recursive=True)
        return matches[0] if matches else None

    # Auto-fill omitted inputs if a base_dir is supplied
    if base_dir:
        logger.info(f"Auto-discovering missing files inside: {base_dir}")
        if not args.cells: args.cells = find_file(base_dir, "cells.zarr.zip")
        if not args.h5ad: args.h5ad = find_file(base_dir, "*_cellcharter.h5ad")
        if not args.celltypist_labels: args.celltypist_labels = find_file(base_dir, "*_predicted_labels.csv")
        if not args.transcripts: args.transcripts = find_file(base_dir, "transcripts.parquet")
        if not args.transcripts_zarr: args.transcripts_zarr = find_file(base_dir, "transcripts.zarr.zip")
        if not args.ome_tiff: args.ome_tiff = find_file(base_dir, "*0000*.ome.tif*")
        if not args.gene_panel: args.gene_panel = find_file(base_dir, "gene_panel.json")

    # Determine execution mode (targeted vs full)
    targeted_mode = bool(args.cells or args.transcripts or args.ome_tiff)
    
    run_cells = (args.cells is not None) if targeted_mode else True
    run_transcripts = (args.transcripts is not None) if targeted_mode else True
    run_tiff = (args.ome_tiff is not None) if targeted_mode else True

    # Run processes
    download_interaction_data(args.output_dir)

    # Copy gene panel if found
    if args.gene_panel and os.path.exists(args.gene_panel):
        dest = os.path.join(args.output_dir, os.path.basename(args.gene_panel))
        if os.path.abspath(args.gene_panel) != os.path.abspath(dest):
            shutil.copy2(args.gene_panel, dest)
            logger.info(f"Copied: {args.gene_panel}")

    if run_cells and args.cells:
        generate_cell_info_zarr(args.cells, args.output_dir, args.labels, args.cell_levels)
        
    if run_transcripts and args.transcripts:
        reformat_and_update_transcripts(args.transcripts, args.transcripts_zarr, args.output_dir, args.threads)

    if run_tiff and args.ome_tiff:
        convert_ome_tiff(args.ome_tiff, args.output_dir)

    cleanup_intermediate_files(args.output_dir)
    
    dataset_config = '../dataset_config.json'
    if os.path.exists(dataset_config):
        shutil.copy(dataset_config, args.output_dir)


def main():
    parser = argparse.ArgumentParser(description="Spatial Transcriptomics Data Prep CLI")
    
    # Optional input source directors (used to auto-fill file args)
    parser.add_argument("-d", "--dir", help="Local base directory to recursively auto-discover Xenium files")
    parser.add_argument("-u", "--uuid", type=str, help="Single UUID string for hisepy pointing to a zipped directory")

    # Core execution requirements
    parser.add_argument("-o", "--output-dir", required=True, help="Workspace destination directory for the generated files")
    parser.add_argument("-t", "--threads", type=int, default=8, help="Number of threads for parallel processing (default: 8)")
    
    # Explicit file inputs (triggers targeted execution if any are specified)
    parser.add_argument("--cells", type=str, help="Explicit path to cells.zarr.zip")
    parser.add_argument("--transcripts", type=str, help="Explicit path to transcripts.parquet")
    parser.add_argument("--transcripts-zarr", type=str, help="Explicit path to transcripts.zarr.zip")
    parser.add_argument("--h5ad", type=str, help="Explicit path to *_cellcharter.h5ad")
    parser.add_argument("--celltypist-labels", type=str, help="Explicit path to *_predicted_labels.csv")
    parser.add_argument("--ome-tiff", type=str, help="Explicit path to OME-TIFF file")
    parser.add_argument("--gene-panel", type=str, help="Explicit path to gene_panel.json")
    
    parser.add_argument(
        "-l", "--labels",  
        help="Optional label CSV file in PATH=BARCODE_COL format. All columns besides the barcode col will be added as labels using their column names. (e.g., /path.csv=Barcodes)"
    )
    parser.add_argument(
        "--cell-levels",  
        nargs="*", 
        default=None,
        help="Optional label CSV file in PATH=BARCODE_COL format. All columns besides the barcode col will be added as labels using their column names. (e.g., /path.csv=Barcodes)"
    )
    
    args = parser.parse_args()

    print(args.cell_levels)
    print('--------------------------')

    # Fail early if missing packages
    bash_script = """
    eval "$(conda shell.bash hook)"
    echo "checking for bioformats2raw..."
    bioformats2raw --help >/dev/null
    echo "checking for raw2ometiff..."
    raw2ometiff --help >/dev/null
    """

    try:
        subprocess.run(bash_script, shell=True, check=True, executable='/bin/bash')
        logger.info("bioformats2raw and raw2ometiff are installed and located. Nice.")
    except subprocess.CalledProcessError as e:
        logger.error(f"Need to install bioformats2raw and raw2ometiff. \n run `$ conda install -c ome bioformats2raw raw2ometiff`")

    # Targeted execution strictly to append labels to an existing output zarr
    if args.dir and args.labels and not (args.cells or args.transcripts or args.ome_tiff):
        logger.info("=== Adding cell labels to existing cell_info.zarr ===")
        add_new_labels_to_cells_zarr(args.output_dir, args.labels)
        return

    logger.info("=== Starting Xenium Data Prep Pipeline ===")
    
    if args.uuid:
        logger.info(f"Mode: hisepy UUID ({args.uuid})")
        try:
            import hisepy as hp
        except ImportError:
            logger.error("The 'hisepy' package is required for -u/--uuid but was not found.")
            return

        logger.info("Caching zipped directory via hisepy...")
        paths = hp.cache_files([args.uuid])
        
        if not paths:
            logger.error(f"Failed to cache files for UUID: {args.uuid}")
            return
            
        cached_zip_path = paths if isinstance(paths, str) else paths[0]
        
        if not os.path.exists(cached_zip_path):
            logger.error(f"Cached path does not exist: {cached_zip_path}")
            return
            
        with tempfile.TemporaryDirectory() as temp_dir:
            logger.info("Unzipping downloaded bundle to temporary directory...")
            try:
                shutil.unpack_archive(cached_zip_path, temp_dir)
                run_pipeline(args, base_dir=temp_dir)
            except Exception as e:
                logger.error(f"Failed to unzip and run pipeline on {cached_zip_path}: {e}")
                return
    else:
        # Defaults to None unless -d is passed
        run_pipeline(args, base_dir=args.dir)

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