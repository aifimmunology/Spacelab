#!/usr/bin/env python3

"""
Usage:

Local directory mode:
python prep_xenium_data.py -d /path/to/input -o /path/to/output

Hisepy UUID mode (single zipped directory):
python prep_xenium_data.py -u SINGLE_UUID_STRING -o /path/to/output
"""

import os
import glob
import json
import re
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
from collections import defaultdict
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

    The characters 'a' through 'p' are mapped back to hex digits '0' through 'f'.

    see:
    https://www.10xgenomics.com/support/software/xenium-onboard-analysis/latest/advanced/xoa-output-zarr#cellID 
    """
    # extract the shifted hex part before the dash
    shifted_str = str(cell_id_str).split('-')[0]

    # map back from shifted characters [a-p] to hex [0-9a-f]
    shifted_to_hex = {
        'a': '0', 'b': '1', 'c': '2', 'd': '3',
        'e': '4', 'f': '5', 'g': '6', 'h': '7',
        'i': '8', 'j': '9', 'k': 'a', 'l': 'b',
        'm': 'c', 'n': 'd', 'o': 'e', 'p': 'f'
    }
    hex_str = ''.join(shifted_to_hex.get(c, c) for c in shifted_str)

    # convert back to integer
    try:
        return int(hex_str, 16)
    except ValueError:
        return cell_id_str


def encode_int_to_cell_id(cell_id_int: int, suffix: str = "-1") -> str:
    """
    Encodes an integer back into a Xenium-style cell ID string 
    of the form 'abcdefgh-1'.

    The hex digits '0' through 'f' are mapped forward to characters 'a' through 'p'.
    """
    # 1. Convert integer to hex string and remove the '0x' prefix
    try:
        hex_str = hex(cell_id_int)[2:]
    except TypeError:
        return str(cell_id_int)
        
    # 2. Pad the hex string to 8 characters with leading zeros
    # (Xenium cell IDs typically have an 8-character prefix)
    hex_str = hex_str.zfill(8)

    # 3. Map forward from hex [0-9a-f] to shifted characters [a-p]
    hex_to_shifted = {
        '0': 'a', '1': 'b', '2': 'c', '3': 'd',
        '4': 'e', '5': 'f', '6': 'g', '7': 'h',
        '8': 'i', '9': 'j', 'a': 'k', 'b': 'l',
        'c': 'm', 'd': 'n', 'e': 'o', 'f': 'p'
    }
    
    shifted_str = ''.join(hex_to_shifted.get(c, c) for c in hex_str)

    # 4. Append the standard suffix
    return f"{shifted_str}-{suffix}"
    


def add_new_labels_to_cells_zarr(data_dir: str, label_args: list):

    p = Path(data_dir) / "cell_info.zarr"
    cz = zarr.open(p)
    current_options = cz.attrs['annotation_dropdown_options']

    for label_arg in label_args:
        if '=' not in label_arg:
            logger.error(f"Invalid label format: '{label_arg}'. Expected format is NAME=PATH=BARCODES=LABELS. Skipping.")
            continue
            
        name, path, barcode_col, label_col = label_arg.split('=', 3)
        
        if ' ' in name:
            logger.error(f"Label name cannot contain spaces: '{name}'. Skipping.")
            continue
            
        if not os.path.exists(path):
            logger.error(f"Label file not found: {path}. Skipping.")
            continue
            
        logger.info(f"Loading custom labels '{name}' from {path}")

        df = pd.read_csv(path, dtype={barcode_col: str, label_col: str})
        
        if label_col not in df.columns or barcode_col not in df.columns:
            logger.error(f"Label file {path} must contain {label_col} and {barcode_col} columns. Skipping.")
            continue

        existing_decoded_ids = cz['obs'].cell_id[:]
        
        # 1. Pre-fill the entire target array with "Unknown"
        # This automatically handles filling any unused indices at the end
        sorted_labels_to_add = ['Unknown'] * len(existing_decoded_ids)
        
        # 2. Create a fast O(1) lookup dictionary mapping {existing_decoded_id: index}
        id_to_index = {cell_id: idx for idx, cell_id in enumerate(existing_decoded_ids)}
        
        # 3. Extract the IDs and the actual text labels from your DataFrame
        encoded_ids_to_add = df[barcode_col].tolist()
        
        # NOTE: Replace 'predicted_labels' with your actual label column name if it differs
        labels_to_add = df[label_col].tolist() 
        
        unmatched_new_ids_count = 0
        
        # 4. Map the labels to the exact index they belong to
        for encoded_id, label in zip(encoded_ids_to_add, labels_to_add):
            decoded_id = decode_cell_id_to_int(encoded_id)
            
            # Check if the decoded ID exists in our Zarr store
            if decoded_id in id_to_index:
                target_idx = id_to_index[decoded_id]
                sorted_labels_to_add[target_idx] = label
            else:
                # If it's not found in the existing Zarr cells, skip it
                unmatched_new_ids_count += 1
                
        # Optional: Helpful logging to see exactly what happened
        if unmatched_new_ids_count > 0:
            logger.info(f'WARNING: {unmatched_new_ids_count} cell IDs from the CSV could not be matched to existing cells and were skipped.')
            
        unknown_count = sorted_labels_to_add.count('Unknown')
        if unknown_count > 0:
            logger.info(f'INFO: {unknown_count} existing cells did not receive a label from the CSV. Filled with "Unknown".')
        
        if name in cz['obs']:
            logger.info(f"Overwriting existing group '{name}' in Zarr.")
            del cz['obs'][name]
            
        new_group = cz['obs'].create_group(name)

        # encode data for zarr
        categories, codes = np.unique(df[label_col].values, return_inverse=True)
        codes_uint8 = codes.astype(np.uint8)
        new_group.create_dataset('codes', data=codes_uint8, chunks=(100000,))
        new_group.attrs['categories'] = categories.tolist()
        cz.attrs['annotation_dropdown_options'].append(name)

        current_options.append(name)
    
    # update attrs with new options
    cz.attrs['annotation_dropdown_options'] = current_options

def copy_local_xenium_files(input_dir: str, target_dir: str, tiff_path: str):
    """Copies required Xenium files from a local input directory to target_dir."""
    logger.info(f"Copying files from {input_dir} to {target_dir}")
    os.makedirs(target_dir, exist_ok=True)

    required_patterns = [
        "analysis.zarr.zip",
        "cells.zarr.zip",
        "transcripts.parquet",
        "transcripts.zarr.zip",
        "gene_panel.json",
        "*_cellcharter.h5ad",
        "*_predicted_labels.csv",
        "*.ome.tif",
        "*.ome.tiff"
    ]

    for pattern in required_patterns:
        search_path = os.path.join(input_dir, "**", pattern)
        matched_files = glob.glob(search_path, recursive=True)
        
        for file_path in matched_files:
            if os.path.isfile(file_path):
                filename = os.path.basename(file_path)
                dest = os.path.join(target_dir, filename)
                if not os.path.exists(dest):
                    shutil.copy2(file_path, dest)
                    logger.info(f"Copied: {filename}")
                else:
                    logger.debug(f"Skipped (already exists): {filename}")
    if tiff_path:
        shutil.copy2(tiff_path, target_dir)
        logger.info(f"Copied: {tiff_path}")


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


def match_cell_labs_based_on_id(id_to_lab_hash: dict, lab_key: str, zarr_ids: np.ndarray, indices_to_drop: list=[]) -> list[str]:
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


def generate_cell_info_zarr(target_dir: str, args, label_args: list):
    """Generates cell_info.zarr from cells.zarr.zip and h5ad (if available), applying custom labels."""
    logger.info("Generating cell_info.zarr...")
    cells_zarr_path = os.path.join(target_dir, "cells.zarr.zip")
    h5ad_files = glob.glob(os.path.join(target_dir, "*_cellcharter.h5ad"))
    out_zarr_path = os.path.join(target_dir, "cell_info.zarr")

    cell_id_to_lab_hash = {}
    annotation_options = []
    
    indices_to_drop = []
    
    if not os.path.exists(cells_zarr_path):
        logger.warning(f"Missing {cells_zarr_path}. Skipping cell_info.zarr generation.")
        return

    try:
        # Extract polygon boundaries
        logger.info("Extracting cell boundaries from cells.zarr.zip")
        z_cells = zarr.open(cells_zarr_path, mode='r')
        
        # Safely locate the 'Cell boundaries' array 
        if 'polygon_set_display_names' in z_cells.attrs and 'Cell boundaries' in z_cells.attrs['polygon_set_display_names']:
            cell_seg_index = z_cells.attrs['polygon_set_display_names'].index('Cell boundaries')
        else:
            cell_seg_index = 1 if len(z_cells.polygon_sets) > 1 else 0
            
        cell_boundaries_data = z_cells.polygon_sets[cell_seg_index].vertices[:]

        # cell id from zarr
        if 'cell_id' in z_cells:
            zarr_cell_ids = z_cells['cell_id'][:]

        # Process AnnData
        if h5ad_files:
            h5ad_path = h5ad_files[0]
            logger.info(f"Processing AnnData from {os.path.basename(h5ad_path)}")
            adata = sc.read_h5ad(h5ad_path)
            if isinstance(adata.X, np.matrix) or hasattr(adata.X, "todense"):
                adata.X = adata.X.todense()

            # extract cellcharter labs
            try:
                adata_dict = adata.obs[['cell_id','cluster_cellcharter']].set_index('cell_id')['cluster_cellcharter'].to_dict()
                cell_id_to_lab_hash['cluster_cellcharter'] = adata_dict

                annotation_options.append('cluster_cellcharter')
                
            
            except KeyError:
                logger.warning(f'cell_id and/or cluster_cellcharter not found in {h5ad_path}, skipping')
        else:
            logger.info("No h5ad found. Creating baseline AnnData object with cell boundaries.")
            n_cells = cell_boundaries_data.shape[0]
            adata = sc.AnnData(X=scipy.sparse.csr_matrix((n_cells, 1), dtype=np.float32))
            
            # Extract and parse Xenium cell IDs to allow matching with CSV labels
            if 'cell_id' in z_cells:
                zarr_cell_ids = z_cells['cell_id'][:]

                # zarr_cell_ids is already an int and does not need to be decoded
                if zarr_cell_ids.ndim == 2 and zarr_cell_ids.shape[1] >= 2:
                    str_cell_ids = zarr_cell_ids[:,0].astype(str)
                else:
                    str_cell_ids = zarr_cell_ids.astype(str)
                
                adata.obs.index = str_cell_ids
                adata.obs['cell_id'] = str_cell_ids
            else:
                adata.obs.index = np.arange(n_cells).astype(str)
                adata.obs['cell_id'] = adata.obs.index


        # 1. Process base CellTypist predicted labels if present
        labels_files = glob.glob(os.path.join(target_dir, "*_predicted_labels.csv"))
        if labels_files:
            df_base = pd.read_csv(labels_files[0])
            if 'predicted_labels' in df_base.columns:
                lab_key = 'CellTypist_predicted_labels'
                cell_id_to_lab_hash[lab_key] = df_base.set_index('cell_id')['predicted_labels'].to_dict()
                
                matched_celltypist_labels, indices_to_drop = match_cell_labs_based_on_id(
                    cell_id_to_lab_hash[lab_key], lab_key, zarr_cell_ids, indices_to_drop)

                adata.obs[lab_key] = matched_celltypist_labels
                annotation_options.append(lab_key)
                

        # 2. Process dynamically supplied user labels
        if label_args:
            if label_args == ['default']:
                # use default clustering from xenium
                d_path = f'{args.d}/analysis/clustering'
                label_args = [f'{folder}={d_path}/{folder}/clusters.csv=Barcode=Cluster' for folder in os.listdir(d_path)]
                
            for label_arg in label_args:
                if '=' not in label_arg:
                    logger.error(f"Invalid label format: '{label_arg}'. Expected format is NAME=PATH. Skipping.")
                    continue
                    
                name, path, barcode_col, label_col = label_arg.split('=', 3)
                
                if ' ' in name:
                    logger.error(f"Label name cannot contain spaces: '{name}'. Skipping.")
                    continue
                    
                if not os.path.exists(path):
                    logger.error(f"Label file not found: {path}. Skipping.")
                    continue
                    
                logger.info(f"Loading custom labels '{name}' from {path}")
                try:
                    df = pd.read_csv(path, dtype={barcode_col: str, label_col: str})
                    
                    if label_col not in df.columns or barcode_col not in df.columns:
                        logger.error(f"Label file {path} must contain {label_col} and {barcode_col} columns. Skipping.")
                        continue
                        
                    cell_id_to_lab_hash[name] = df.set_index(barcode_col)[label_col].to_dict()
                    
                    matched_lab_labels, indices_to_drop = match_cell_labs_based_on_id(
                        cell_id_to_lab_hash[name], name, zarr_cell_ids, indices_to_drop)
    
                    adata.obs[name] = matched_lab_labels
                    annotation_options.append(name)
                    
                except Exception as e:
                    logger.error(f"Failed to process custom label file {path}: {e}")

        # Ensure 'None' acts as an explicit column so JS can correctly fetch `cells_info.zarr/obs/None` 
        adata.obs['All cells'] = '0'
        adata.obs['All cells'] = adata.obs['All cells'].astype('category')
            
        polygon_offset = int(cell_boundaries_data[0].shape[0])
        adata.uns['polygon_offset'] = polygon_offset

        # remove polygons that don't have labels
        trimmed_cell_boundaries_data = np.delete(cell_boundaries_data, indices_to_drop, axis=0)
        adata.uns['polygon_vertices'] = trimmed_cell_boundaries_data.flatten()
        
        n_unique_obs = [len(pd.unique(adata.obs[obs])) for obs in adata.obs_keys()]

        if os.path.exists(out_zarr_path):
            logger.info(f"Removing existing {out_zarr_path} to write updated Zarr.")
            shutil.rmtree(out_zarr_path)

        # Write to Zarr
        logger.info(f"Writing anndata to {os.path.basename(out_zarr_path)}")
        adata.write_zarr(out_zarr_path, chunks=(adata.shape[0], 5))

        # Update Zarr attributes for Javascript front-end
        z_out = zarr.open(out_zarr_path, mode='a')
        
        # Copy root level attributes from cells.zarr to cell_info.zarr
        logger.info("Copying root attributes from cells.zarr.zip to cell_info.zarr...")
        z_out.attrs.update(z_cells.attrs)
        
        z_out.attrs['polygon_offset'] = polygon_offset
        z_out.attrs['obs_groups'] = list(adata.obs_keys())
        z_out.attrs['n_unique_obs'] = n_unique_obs
        
        z_out.attrs['annotation_dropdown_options'] = ['All cells'] + annotation_options

        for obs in z_out.attrs['obs_groups']:
            try:
                cats = z_out.obs[obs].categories[:]
                z_out.obs[obs].attrs['categories'] = cats.tolist()
            except AttributeError:
                pass # Continuous variables won't have categories
                
        logger.info("Successfully generated cell_info.zarr")

    except Exception as e:
        logger.error(f"Error generating cell_info.zarr: {e}", exc_info=True)
        


def process_gene_worker(gene_idx, pos_data, qv_data, positions_group, q_scores_group, compressor):
    """Worker function to write a single gene's dataset arrays to Zarr."""
    positions_group.create_dataset(str(gene_idx), data=pos_data, chunks=True, compressor=compressor)
    q_scores_group.create_dataset(str(gene_idx), data=qv_data, chunks=True, compressor=compressor)


def reformat_and_update_transcripts(target_dir: str, max_workers: int = 8):
    """Transforms transcripts.parquet to a highly optimized Zarr format."""
    transcripts_parquet = os.path.join(target_dir, "transcripts.parquet")
    transcripts_zarr_zip = os.path.join(target_dir, "transcripts.zarr.zip")
    transcripts_transformed = os.path.join(target_dir, "transformed_transcripts.zarr")

    if not os.path.exists(transcripts_parquet):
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
    
    # filter out any genes that are actually controls (e.g., "negcontrol_1", "unassignedcodeword_5", etc.)
    gene_names = [
        g for g in all_genes 
        if not (g.lower().startswith('negcontrol') or g.lower().startswith('unassignedcodeword'))
    ]
    
    num_genes = len(gene_names)

    logger.info(f"Found {num_genes} valid target genes (filtered out controls). Grouping coordinates and Q-scores...")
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

            # Submit gene data to thread pool to compress and write asynchronously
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

    if os.path.exists(transcripts_zarr_zip):
        logger.info("Copying root attributes from transcripts.zarr.zip to transformed_transcripts.zarr...")
        try:
            tz = zarr.open(transcripts_zarr_zip, mode='r')
            # Copy top level attrs
            zarr_root.attrs.update(tz.attrs)
            zarr_root.attrs["number_genes"] = num_genes # update gene counts after filtering unassigned and controlled

            if 'density' in tz and 'gene' in tz['density']:
                if 'density' not in zarr_root:
                    zarr_root.create_group('density')
                zarr.copy(tz['density/gene'], zarr_root['density'], name='gene', if_exists='replace')
                logger.info("Successfully copied 'density/gene' from transcripts.zarr.zip.")
        except Exception as e:
            logger.error(f"Failed to copy from {transcripts_zarr_zip}: {e}")
    else:
        logger.warning(f"Could not find {transcripts_zarr_zip} to copy root attributes.")

    logger.info("Transcripts transformation completed successfully.")



def convert_ome_tiff(target_dir: str, source_file_path: str = None):
    """Executes the bash commands to convert OME-TIFF files and extracts channel metadata."""
    
    # Hardcoded default colors for the first 4 channels
    DEFAULT_COLORS = [
        [0, 26, 255],
        [7, 245, 59],
        [252, 3, 198],
        [255, 255, 0],
    ]

    # Helper function to map text colors to RGB arrays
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
                if k in c:
                    return v
        return None

    if not source_file_path:
        # Find any ome.tiff file containing '0000' in its name
        search_pattern = os.path.join(target_dir, "*0000*.ome.tif*")
        matching_files = glob.glob(search_pattern)
        
        if not matching_files:
            logger.warning(f"No image matching '*0000*.ome.tif*' found in {target_dir}. Skipping bioformats conversion.")
            return
        
        # Warn if multiple matches are found, but default to the first one
        if len(matching_files) > 1:
            logger.warning(f"Multiple matching files found for pattern '*0000*.ome.tif*'. Defaulting to: {os.path.basename(matching_files[0])}")
        
        source_file_path = matching_files[0]
        
    target_file = os.path.basename(source_file_path)

    logger.info(f"Extracting channel metadata from {target_file}...")
    try:

        with tifffile.TiffFile(source_file_path) as tif:
            ome_xml_data = tif.ome_metadata
        
        if ome_xml_data:
            root = ET.fromstring(ome_xml_data)
            namespace = {'ome': 'http://www.openmicroscopy.org/Schemas/OME/2016-06'}
            pixels_elem = root.find('.//ome:Pixels', namespace)
            
            size_as_float = 1.0 # Safe default
            if pixels_elem is not None:
                physical_size_x = pixels_elem.get('PhysicalSizeX')
                if physical_size_x:
                    try:
                        size_as_float = float(physical_size_x) 
                    except ValueError:
                        pass
    
            ome = from_xml(ome_xml_data)
            channels_info = []
            
            # Grab channels from the first image in the OME-XML
            if ome.images and ome.images[0].pixels.channels:
                for idx, channel in enumerate(ome.images[0].pixels.channels):
                    
                    # 1. Build a dictionary of ALL custom key-value pairs for this channel
                    channel_kv = {}
                    
                    # 1A. Check linked MapAnnotations (Standard OME-XML way)
                    if hasattr(ome, 'structured_annotations') and ome.structured_annotations:
                        for ref in getattr(channel, 'annotation_refs', []):
                            for ann in ome.structured_annotations:
                                if getattr(ann, 'id', None) == ref.id:
                                    val = getattr(ann, 'value', None)
                                    if hasattr(val, 'm'):  # ome-types MapAnnotation
                                        for m_item in val.m:
                                            channel_kv[m_item.k] = m_item.value
                                    elif isinstance(val, dict):
                                        channel_kv.update(val)
                                        
                    # 1B. Check direct XML attributes & XMLAnnotation Key-Value tags
                    channel_elem = root.find(f'.//ome:Channel[@ID="{channel.id}"]', namespace)
                    if channel_elem is not None:
                        channel_kv.update(channel_elem.attrib)
                        for child in channel_elem.iter():
                            k = child.attrib.get('Key')
                            v = child.attrib.get('Value')
                            if k and v:
                                channel_kv[k] = v
                            
                            # Catch generic tags like <Purpose>Nuclear</Purpose>
                            tag_name = child.tag.split('}')[-1]
                            if child.text and child.text.strip():
                                channel_kv[tag_name] = child.text.strip()

                    # 2. Extract values based on the keys you provided
                    long_name = channel_kv.get("Long name", "")
                    purpose = channel_kv.get("Purpose", "")
                    
                    if long_name and purpose:
                        final_channel_name = f"{long_name}: {purpose}"
                    else:
                        final_channel_name = long_name or purpose or channel.name or f"Channel_{idx}"

                    # Helper to safely parse strings into ints
                    def safe_int(key, default_val):
                        val = channel_kv.get(key)
                        if val is not None:
                            try:
                                return int(float(val))
                            except (ValueError, TypeError):
                                pass
                        return default_val

                    # 3. Pull Contrast Limits
                    c_min = safe_int("Observed min", 0)
                    c_max = safe_int("Observed max", 40000)
                    c_default_lower = safe_int("Suggested LUT min", 15000)
                    c_default_upper = safe_int("Suggested LUT max", 33000)

                    # 4. Determine color mapping
                    color_str = channel_kv.get("Channel", "")
                    mapped_color = resolve_color(color_str)
                    
                    if mapped_color:
                        channel_color = mapped_color
                    elif idx < len(DEFAULT_COLORS):
                        channel_color = DEFAULT_COLORS[idx]
                    else:
                        channel_color = [random.randint(0, 255), random.randint(0, 255), random.randint(0, 255)]

                    # 5. Append to the final JSON structure
                    channels_info.append({
                        "channel_number": idx,
                        "channel_name": final_channel_name,
                        "color": channel_color,
                        "contrast": {
                            "min": c_min,
                            "max": c_max,
                            "defaultLower": c_default_lower,
                            "defaultUpper": c_default_upper
                        }
                    })
            
            # Write to config.json in the target directory
            config_path = os.path.join(target_dir, "tiff_config.json")
            with open(config_path, "w") as config_file:
                json.dump({"physical_size_x": size_as_float, "channels": channels_info}, config_file, indent=4)
                
            logger.info(f"Successfully wrote channel metadata to {config_path}")
        else:
            logger.warning(f"No OME-XML metadata found in {target_file}.")
            
    except Exception as e:
        logger.error(f"Failed to extract OME-TIFF metadata: {e}")

    logger.info(f"Starting OME-TIFF conversion with bioformats on {target_file}...")

    # Initialize conda environment and execute commands
    bash_script = f"""
    cd "{target_dir}"
    eval "$(conda shell.bash hook)"
    
    echo "Running bioformats2raw..."
    bioformats2raw {target_file} morphology_focus_bioformats.zarr --max-workers 8 --tile_width 512 --tile_height 512 -p
    
    echo "Running raw2ometiff..."
    raw2ometiff morphology_focus_bioformats.zarr morphology_focus_bioformats.ome.tif --compression zlib -p
    """

    try:
        subprocess.run(bash_script, shell=True, check=True, executable='/bin/bash')
        logger.info("OME-TIFF conversion completed successfully.")
    except subprocess.CalledProcessError as e:
        logger.error(f"OME-TIFF conversion script failed with exit code {e.returncode}.")
        




def cleanup_intermediate_files(target_dir: str):
    """Deletes intermediate or raw files to save disk space after successful processing."""
    logger.info("Cleaning up intermediate and raw files from output directory...")
    
    # Static files/dirs to delete
    targets = [
        "output.zarr",
        "transcripts.zarr.zip",
        "transcripts.parquet",
        "morphology.ome.tif",
        "morphology.ome.tiff",
        "cells.zarr.zip",
        "analysis.zarr.zip",
        "morphology_focus_bioformats.zarr",
        
    ]
    
    # Add files matching *0000*.ome.tif, *0001*.ome.tif, *0002*.ome.tif, *0003*.ome.tif
    for i in range(4):
        pattern = os.path.join(target_dir, f"*{i:04d}*.ome.tif*")
        for f in glob.glob(pattern):
            targets.append(os.path.basename(f))
            
    # Use a set to avoid attempting to delete the same file twice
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

def run_tissue_pipeline(tissue_dir: str, args: argparse.Namespace):
    """Executes the processing steps for a specific tissue directory."""
    logger.info(f"Running pipeline for tissue in: {tissue_dir}")
    
    # Log cell count if available
    cells_zarr_path = os.path.join(tissue_dir, "cells.zarr.zip")
    if os.path.exists(cells_zarr_path):
        try:
            z = zarr.open(cells_zarr_path, mode='r')
            if 'number_cells' in z.attrs:
                cells = z.attrs['number_cells']
                logger.info(f"Found {cells:,} cells for this tissue.")
                logger.info("-" * 40)
        except Exception as e:
            logger.debug(f"Could not read cell count from {cells_zarr_path}: {e}")

    download_interaction_data(tissue_dir)
    generate_cell_info_zarr(tissue_dir, args, args.labels)

    if not args.skip_genes:
        reformat_and_update_transcripts(tissue_dir, max_workers=args.threads)

    if not args.skip_tiff:
        convert_ome_tiff(tissue_dir, args, args.tiff)

    if not args.keep_intermediates:
        cleanup_intermediate_files(tissue_dir)
    else:
        logger.info("Skipping intermediate file cleanup as requested.")

    # copy dataset config
    shutil.copy('../dataset_config.json', tissue_dir)

def main():
    parser = argparse.ArgumentParser(description="Spatial Transcriptomics Data Prep CLI")
    
    # Mutually exclusive group for input source
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("-d", "--dir", help="Local directory containing raw Xenium files")
    group.add_argument("-u", "--uuid", type=str, help="Single UUID string for hisepy pointing to a zipped directory")

    parser.add_argument("-o", "--output-dir", help="Workspace destination directory for the tissue(s)")
    parser.add_argument("-t", "--threads", type=int, default=8, help="Number of threads for parallel processing (default: 8)")
    parser.add_argument("--tiff", type=str, help="Path to OME-TIFF file.")
    parser.add_argument("--skip-tiff", action="store_true", help="Skip processing ome-tiff")
    parser.add_argument("--skip-genes", action="store_true", help="Skip processing transcripts.zarr")
    parser.add_argument("--keep-intermediates", action="store_true", help="Do not delete raw/intermediate files at the end of the pipeline")
    
    parser.add_argument(
        "-l", "--labels", 
        nargs="*", 
        default=[], 
        help="""Optional label CSV files in NAME=PATH=BARCODE_COL=LABEL=COL format (e.g., labels=/path.csv=Barcodes=Celltype). Names cannot contain spaces.
        can also just use `default` to include default xenium clustering. """
    )
    
    args = parser.parse_args()

    # fail early if missing packages
    bash_script = f"""
    eval "$(conda shell.bash hook)"
    
    echo "checking for bioformats2raw..."
    bioformats2raw --help
    
    echo "checking for raw2ometiff..."
    raw2ometiff --help
    """

    try:
        subprocess.run(bash_script, shell=True, check=True, executable='/bin/bash')
        logger.info("bioformats2raw and raw2ometiff are installed and located. Nice.")
    except subprocess.CalledProcessError as e:
        logger.error(f"Need to install bioformats2raw and raw2ometiff {e.returncode}. \n run `$ conda install -c ome bioformats2raw raw2ometiff`")

    if args.dir and args.labels and not args.output_dir:
        # add new labels to cell_info.zarr
        if os.path.exists(args.dir):
            logger.info("=== Adding cell labels to cell_info.zarr ===")
            add_new_labels_to_cells_zarr(args.dir, args.labels)
            return # skip rest of pipeline

    logger.info("=== Starting Xenium Data Prep Pipeline ===")
    
    if args.dir:
        # Local Directory Mode
        if not args.output_dir:
            logger.error("Missing required argument: -o/--output-dir")
            return
            
        logger.info(f"Mode: Local Directory ({args.dir})")
        copy_local_xenium_files(args.dir, args.output_dir, args.tiff)
        run_tissue_pipeline(args.output_dir, args)

    elif args.uuid:
        if not args.output_dir:
            logger.error("Missing required argument: -o/--output-dir")
            return
            
        # Hisepy UUID Mode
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
            
        # Handle string or list response from hp.cache_files
        cached_zip_path = paths if isinstance(paths, str) else paths[0]
        
        if not os.path.exists(cached_zip_path):
            logger.error(f"Cached path does not exist: {cached_zip_path}")
            return
            
        logger.info(f"Cached zip file retrieved at: {cached_zip_path}")
        
        # Unpack securely to a temporary directory, then copy specific files
        with tempfile.TemporaryDirectory() as temp_dir:
            logger.info("Unzipping downloaded bundle to temporary directory...")
            try:
                shutil.unpack_archive(cached_zip_path, temp_dir)
            except Exception as e:
                logger.error(f"Failed to unzip {cached_zip_path}: {e}")
                return
                
            # Use the existing function to parse through the unzipped contents
            # and move the required targets to the final args.output_dir
            logger.info("Locating and copying required files from unzipped directory...")
            copy_local_xenium_files(temp_dir, args.output_dir, args.tiff)
            
        # Continue with processing on the isolated, copied data
        run_tissue_pipeline(args.output_dir, args)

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