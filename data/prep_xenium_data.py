#!/usr/bin/env python3

'''
Example usage:

python 07_viz_app_data_conversion.py -u fa46ad71-d263-4f3f-96e1-89e89c764dd4 39886623-d525-4340-8a71-aac76adaab98

'''

import argparse
import glob
import json
import logging
import os
import random
import shutil
import subprocess
import uuid as uuid_lib
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed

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
                        raise ValueError(f"Collision: '{l}' in {level} appears under multiple parents")
              
            hierarchy[parent][level] = list(labels)
      
    return hierarchy
    

def generate_cell_info_zarr(uuid: str, cells_zarr_path: str, master_zarr_dir: str, label_arg: str = None, hierarchy_levels: list | None = None) -> int:
    """Generates cell_info.zarr INSIDE the master OME-Zarr directory."""
    logger.info(f"[{uuid}] Generating cell_info.zarr inside master Zarr...")
    
    out_zarr_path = os.path.join(master_zarr_dir, "cell_info.zarr")
    
    if not cells_zarr_path or not os.path.exists(cells_zarr_path):
        logger.error(f"Missing {cells_zarr_path}. Cannot generate cell_info.zarr.")
        return 0

    cell_id_to_lab_hash = {}
    annotation_options = []
    indices_to_drop = []

    logger.info(f"[{uuid}] Extracting cell boundaries from {cells_zarr_path}")
    z_cells = zarr.open(cells_zarr_path, mode='r')
    
    if 'polygon_set_display_names' in z_cells.attrs and 'Cell boundaries' in z_cells.attrs['polygon_set_display_names']:
        cell_seg_index = z_cells.attrs['polygon_set_display_names'].index('Cell boundaries')
    else:
        cell_seg_index = 1 if len(z_cells.polygon_sets) > 1 else 0
        
    cell_boundaries_data = z_cells.polygon_sets[cell_seg_index].vertices[:]

    n_cells = 0
    if 'cell_id' in z_cells:
        zarr_cell_ids = z_cells['cell_id'][:]
        n_cells = len(zarr_cell_ids)

    if label_arg:
        if '=' not in label_arg:
            logger.error(f"Invalid label format: '{label_arg}'. Expected format is PATH=BARCODE_COL_NAME. Skipping.")
            
        path, barcode_col = label_arg.split('=', 1)
            
        if not os.path.exists(path):
            logger.error(f"Label file not found: {path}. Skipping.")
            
        logger.info(f"[{uuid}] Loading custom labels from {path}")
        df = pd.read_csv(path)
        
        if barcode_col not in df.columns:
            logger.error(f"Label file {path} must contain {barcode_col} column. Skipping.")

        labels_to_add = [col for col in df.columns if col != barcode_col]

        adata = sc.AnnData(X=scipy.sparse.csr_matrix((n_cells, 1), dtype=np.float32))
        adata.obs.index = df[barcode_col]

        for label_col in labels_to_add:
            if label_col == 'Unnamed: 0': continue

            cell_id_to_lab_hash[label_col] = df.set_index(barcode_col)[label_col].to_dict()

            matched_lab_labels, indices_to_drop = match_cell_labs_based_on_id(
                cell_id_to_lab_hash[label_col], label_col, zarr_cell_ids, indices_to_drop)

            if matched_lab_labels and isinstance(matched_lab_labels[0], int):
                matched_lab_labels = [str(i) for i in matched_lab_labels]
            
            adata.obs[label_col] = matched_lab_labels
            annotation_options.append(label_col)

    else:
        adata = sc.AnnData(X=scipy.sparse.csr_matrix((n_cells, 1), dtype=np.float32))

    adata.obs['None'] = 'All cells'
    adata.obs['None'] = adata.obs['None'].astype('category')
        
    polygon_offset = int(cell_boundaries_data[0].shape[0])
    adata.uns['polygon_offset'] = polygon_offset

    trimmed_cell_boundaries_data = np.delete(cell_boundaries_data, indices_to_drop, axis=0)
    adata.uns['polygon_vertices'] = trimmed_cell_boundaries_data.flatten()
    
    n_unique_obs = [len(pd.unique(adata.obs[obs])) for obs in adata.obs.columns.tolist()]

    if os.path.exists(out_zarr_path):
        shutil.rmtree(out_zarr_path)

    logger.info(f"[{uuid}] Writing anndata to {out_zarr_path}")
    adata.write_zarr(out_zarr_path, chunks=(adata.shape[0], 5))

    z_out = zarr.open(out_zarr_path, mode='a')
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

    if hierarchy_levels:
        celltype_hierarchy = build_celltype_hierarchy(adata, hierarchy_levels)
        z_out.attrs['celltype_hierarchy'] = {'celltype_hierarchy_levels': hierarchy_levels, 'keys': celltype_hierarchy}
    else:
        z_out.attrs['celltype_hierarchy'] = {'celltype_hierarchy_levels': [], 'keys': {}}
    
    return n_cells


def process_gene_worker(gene_idx, pos_data, qv_data, positions_group, q_scores_group, compressor):
    positions_group.create_dataset(str(gene_idx), data=pos_data, chunks=True, compressor=compressor)
    q_scores_group.create_dataset(str(gene_idx), data=qv_data, chunks=True, compressor=compressor)


def reformat_and_update_transcripts(uuid: str, transcripts_parquet: str, transcripts_zarr_zip: str, master_zarr_dir: str, max_workers: int = 8):
    """Transforms explicit transcripts.parquet to a highly optimized Zarr format INSIDE the master OME-Zarr."""
    logger.info(f"[{uuid}] Starting transcripts transformation from Parquet inside master Zarr...")
    
    transcripts_transformed = os.path.join(master_zarr_dir, "transformed_transcripts.zarr")

    if not transcripts_parquet or not os.path.exists(transcripts_parquet):
        logger.warning(f"[{uuid}] Transcripts not found at {transcripts_parquet}. Skipping formatting.")
        return

    if os.path.exists(transcripts_transformed):
        shutil.rmtree(transcripts_transformed)

    store = zarr.DirectoryStore(transcripts_transformed)
    zarr_root = zarr.group(store=store, overwrite=True)
    positions_group = zarr_root.create_group('positions')
    q_scores_group = zarr_root.create_group('q_scores')

    df = pd.read_parquet(transcripts_parquet, columns=['feature_name', 'x_location', 'y_location', 'qv'])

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
                logger.info(f"[{uuid}] Created zarr datasets for {processed_count}/{num_genes} genes")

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
            logger.error(f"[{uuid}] Failed to copy from {transcripts_zarr_zip}: {e}")
            
    logger.info(f"[{uuid}] Transcripts transformation completed.")


def process_image_and_metadata(uuid: str, source_file_path: str, target_dir: str):
    """
    Process TIFF image to pure NGFF OME-Zarr, generating a colored thumbnail 
    and directly embedding display settings inside .zattrs.
    """
    if not source_file_path or not os.path.exists(source_file_path):
        logger.error(f"[{uuid}] OME-TIFF source path missing: {source_file_path}")
        return

    DEFAULT_COLORS = [[0, 26, 255], [7, 245, 59], [252, 3, 198], [255, 255, 0], [0, 255, 255], [255, 0, 255]]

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

    ome_xml_data = None
    try:
        with tifffile.TiffFile(source_file_path) as tif:
            ome_xml_data = tif.ome_metadata
    except Exception as e:
        logger.warning(f"[{uuid}] Failed to read OME metadata: {e}")

    # Generate colorful thumbnail before bioformats2raw runs
    lowest_res = None
    thumb_img = None
    try:
        logger.info(f"[{uuid}] Extracting total tissue overview for colorful thumbnail...")
        with tifffile.TiffFile(source_file_path) as tif:
            series = tif.series[0]
            lr = series.levels[-1].asarray()
            
            if lr.ndim == 2:
                lr = lr[np.newaxis, :, :]
            elif lr.ndim == 3:
                if lr.shape[-1] <= min(lr.shape[0], lr.shape[1]) and lr.shape[-1] <= 10:
                    lr = np.moveaxis(lr, -1, 0)
            
            lowest_res = lr
            num_physical_channels = lowest_res.shape[0]

            height, width = lowest_res.shape[1:]
            base_rgb = np.zeros((height, width, 3), dtype=np.float32)

            # Map up to 3 channels for a distinct color overview
            if num_physical_channels > 0:
                c0 = lowest_res[0].astype(np.float32)
                vmax = np.percentile(c0, 99.9)
                if vmax > 0: base_rgb[:, :, 2] = np.clip(c0 / vmax, 0, 1) # Blue

            if num_physical_channels > 1:
                c1 = lowest_res[1].astype(np.float32)
                vmax = np.percentile(c1, 99.8)
                if vmax > 0: base_rgb[:, :, 1] = np.clip(c1 / vmax, 0, 1) # Green

            if num_physical_channels > 2:
                red_sum = np.zeros((height, width), dtype=np.float32)
                for i in range(2, num_physical_channels):
                    red_sum += lowest_res[i].astype(np.float32)
                vmax = np.percentile(red_sum, 99.8)
                if vmax > 0: base_rgb[:, :, 0] = np.clip(red_sum / vmax, 0, 1) # Red

            final_uint8 = (np.clip(base_rgb, 0, 1) * 255).astype(np.uint8)
            thumb_img = Image.fromarray(final_uint8)
            
            thumb_img.thumbnail((800, 800), Image.Resampling.LANCZOS)
            
            logger.info(f"[{uuid}] Thumbnail resized safely to {thumb_img.size}")

    except Exception as e:
        logger.warning(f"[{uuid}] Failed to extract pixels for colorful thumbnail: {e}")

    # Parse OME-XML for Names and Colors
    ome_channels_parsed = []
    if ome_xml_data:
        try:
            root = ET.fromstring(ome_xml_data)
            namespace = {'ome': 'http://www.openmicroscopy.org/Schemas/OME/2016-06'}
            ome = from_xml(ome_xml_data)
            if ome.images and ome.images[0].pixels.channels:
                for idx, channel in enumerate(ome.images[0].pixels.channels):
                    channel_kv = {}
                    if hasattr(ome, 'structured_annotations') and ome.structured_annotations:
                        for ref in getattr(channel, 'annotation_refs', []):
                            for ann in ome.structured_annotations:
                                if getattr(ann, 'id', None) == ref.id:
                                    val = getattr(ann, 'value', None)
                                    if val is not None:
                                        ms_list = getattr(val, 'ms', getattr(val, 'm', None))
                                        if ms_list is not None:
                                            for m_item in ms_list: 
                                                channel_kv[m_item.k] = m_item.value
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
                    
                    ome_channels_parsed.append({
                        "name": channel.name,
                        "kv": channel_kv
                    })
        except Exception as parse_e:
            logger.warning(f"[{uuid}] Failed to parse OME-XML properly: {parse_e}")

    channels_info = []
    num_channels_to_process = lowest_res.shape[0] if lowest_res is not None else len(ome_channels_parsed)
    if num_channels_to_process == 0:
        num_channels_to_process = 1

    for idx in range(num_channels_to_process):
        actual_min, actual_max, p99 = 0, 65535, 30000
        
        if lowest_res is not None and idx < lowest_res.shape[0]:
            c_data = lowest_res[idx]
            actual_min = int(np.min(c_data))
            actual_max = int(np.max(c_data))
            p99 = int(np.percentile(c_data, 99.9))
            if p99 <= actual_min:
                p99 = actual_max if actual_max > actual_min else actual_min + 1

        final_channel_name = f"Channel {idx}"
        if num_channels_to_process == 1:
            channel_color = [255, 255, 255]
        elif idx < len(DEFAULT_COLORS):
            channel_color = DEFAULT_COLORS[idx]
        else:
            channel_color = [random.randint(0, 255), random.randint(0, 255), random.randint(0, 255)]

        if idx < len(ome_channels_parsed):
            meta = ome_channels_parsed[idx]
            long_name = meta["kv"].get("Long name", "")
            purpose = meta["kv"].get("Purpose", "")
            
            if long_name and purpose:
                final_channel_name = f"{long_name}: {purpose}"
            else:
                final_channel_name = long_name or purpose or meta["name"] or f"Channel {idx}"
                
            mapped_color = resolve_color(meta["kv"].get("Channel", ""))
            if mapped_color:
                channel_color = mapped_color

            if lowest_res is None:
                def safe_int(key, default_val):
                    val = meta["kv"].get(key)
                    if val is not None:
                        try: return int(float(val))
                        except: pass
                    return default_val
                    
                actual_min = safe_int("Observed min", 0)
                actual_max = safe_int("Observed max", 65535)
                p99 = safe_int("Suggested LUT max", 30000)

        channels_info.append({
            "channel_number": idx,
            "channel_name": final_channel_name,
            "color": channel_color,
            "contrast": {
                "defaultLower": actual_min,
                "defaultUpper": p99
            }
        })

    # The Master Zarr Path
    zarr_out = f"{uuid}-spatial-viz.zarr"
    zarr_out_path = os.path.join(target_dir, zarr_out)

    if os.path.exists(zarr_out_path):
        logger.info(f"[{uuid}] Purging old zarr: {zarr_out}")
        shutil.rmtree(zarr_out_path)

    logger.info(f"[{uuid}] Starting OME-Zarr conversion (bioformats2raw)...")
    bash_script_1 = f"""
    cd "{target_dir}"
    eval "$(conda shell.bash hook)"
    bioformats2raw "{source_file_path}" {zarr_out} --max-workers 8 -p
    """
    try:
        subprocess.run(bash_script_1, shell=True, check=True, executable='/bin/bash')
    except subprocess.CalledProcessError as e:
        logger.error(f"[{uuid}] bioformats2raw failed with exit code {e.returncode}.")
        return

    # INJECT NGFF "OMERO" METADATA AND THUMBNAIL
    logger.info(f"[{uuid}] Injecting NGFF display settings into .zattrs...")
    zattrs_path = os.path.join(zarr_out_path, "0", ".zattrs")
    
    if os.path.exists(zattrs_path):
        try:
            with open(zattrs_path, "r") as f:
                zattrs = json.load(f)
            
            omero_channels = []
            for ch in channels_info:
                hex_color = f"{ch['color'][0]:02x}{ch['color'][1]:02x}{ch['color'][2]:02x}".upper()
                
                omero_channels.append({
                    "active": True,
                    "coefficient": 1.0,
                    "color": hex_color,
                    "family": "linear",
                    "inverted": False,
                    "label": ch["channel_name"],
                    "window": {
                        "min": 0,
                        "max": int(ch["contrast"]["defaultUpper"]*1.5),
                        "start": ch["contrast"]["defaultLower"],
                        "end": ch["contrast"]["defaultUpper"]
                    }
                })
            
            zattrs["omero"] = {
                "version": "0.4",
                "name": "Tissue Image",
                "channels": omero_channels
            }
            
            with open(zattrs_path, "w") as f:
                json.dump(zattrs, f, indent=4)
                
            logger.info(f"[{uuid}] Successfully embedded pure OME-NGFF omero metadata.")
            
            # Save thumbnail cleanly inside the root of the new Zarr
            if thumb_img is not None:
                thumb_path = os.path.join(zarr_out_path, "thumbnail.png")
                thumb_img.save(thumb_path)
                logger.info(f"[{uuid}] Packaged thumbnail.png inside the master Zarr.")

            ome_dir = os.path.join(zarr_out_path, "OME")
            if os.path.exists(ome_dir):
                shutil.rmtree(ome_dir)
                logger.info(f"[{uuid}] Cleaned up obsolete bioformats OME metadata directory.")

        except Exception as e:
            logger.error(f"[{uuid}] Failed to inject .zattrs metadata or thumbnail: {e}")


def main():
    parser = argparse.ArgumentParser(description="Spatial Transcriptomics Data Prep CLI")
    parser.add_argument("-u", "--uuids", nargs='+', required=True, help="list of uuids to xenium run output directories")

    parser.add_argument("-t", "--tissue-ids", nargs='+', required=True, help="list of tissue IDs (batch IDs)")
    parser.add_argument("-d", "--dirs", nargs='+', required=True, help="list of directories containing xenium run output")
    parser.add_argument("-c", "--cellcharter", nargs='+', required=True, help="list of paths to cellcharter h5ad files")
    parser.add_argument("-l", "--cell-labels", nargs='+', required=True, help="list of paths to celltypist (or custom) CSV files")
    parser.add_argument("-g", "--gene-panel", nargs='+', required=True, help="list of paths to gene panel json files")
    parser.add_argument("--cell-levels", nargs='+', required=True, help="list of cell level names (ex: aifi_l1 aifi_l2 aifi_l3) must be in --cell-labels")

    args = parser.parse_args()
    
    project_dir = 'spatial-viz-tmp' # No / at the end!!

    # deploying from a HISE IDE
    if args.uuids:
        if any([args.tissue_ids, args.dirs, args.cellcharter, args.cell_labels, args.gene_panel]):
            logger.error("""
                         When using --uuids, you should not provide --tissue-ids, --dirs, --cellcharter, --cell-labels, or --gene-panel arguments. 
                         These will be automatically retrieved based on the UUIDs provided.""")
            return
        
        import hisepy as hp

        uuids = args.uuids
        paths = hp.cache_files(uuids)

        def move_files(project_dir: str, uuids: list[str], paths: list[str]) -> str:  
            """
            Untar and prep data
            """
            target_dir = f"/home/workspace/{project_dir}"
            os.makedirs(target_dir, exist_ok=True)
            tissue_ids = []
            
            for i, path in enumerate(paths):
                splitpath = path.split('__')
                tissue_id = [i for i in splitpath if i.startswith('TIS') or i.startswith('CP')][0]
                tissue_ids.append(tissue_id)
                os.makedirs(f"{target_dir}/{uuids[i]}", exist_ok=True)
                print(f'---------- {tissue_id} ----------')
                if path.endswith('.tar.gz'):
                    subprocess.run(f'tar -xzf {path} -C {target_dir}/{uuids[i]} --strip-components=1', shell=True, check=True, executable='/bin/bash')
                elif path.endswith('.tar'):
                    subprocess.run(f'tar -xf {path} -C {target_dir}/{uuids[i]} --strip-components=1', shell=True, check=True, executable='/bin/bash')
                else:
                    print(f'{path.split("/")[-1]} must be .tar or .tar.gz')
        
            return tissue_ids
        
        
        tissue_ids = move_files(project_dir, uuids, paths)
        tis_to_uuid = dict(zip(tissue_ids, uuids))
        
        # get additional files for each tissue
        additional_files = ['xenium-cellcharter-h5ad', 'xenium-gene-panel-json']

        if args.cell_labels:
            additional_files.append('xenium-celltypist-predicted-labels-csv')
        
        additional_files_results = hp.get_file_descriptors(query_dict={'fileType': additional_files, 'batchID':tissue_ids})
        additional_files_tissue_ids = additional_files_results['descriptors']['file.batchID'].tolist()
        additional_files_uuids = additional_files_results['descriptors']['file.id'].tolist()
        
        additional_files_paths = hp.cache_files(additional_files_uuids)

        if not args.cell_labels:
            additional_files_paths += args.cell_labels

    # pipeline data
    elif args.dirs:
        if not all([args.tissue_ids, args.cellcharter, args.cell_labels, args.gene_panel]):
            logger.error("When using --dirs, you must also provide --tissue-ids, --cellcharter, --cell-labels, and --gene-panel arguments.")
            return
        paths = args.dirs
        uuids = [str(uuid_lib.uuid4()) for _ in paths]
        additional_files_tissue_ids = args.tissue_ids
        additional_files_paths = args.cellcharter + args.celltypist + args.gene_panel
        tis_to_uuid = dict(zip(additional_files_tissue_ids, uuids))

    else:
        logger.error("Must provide either --uuids or --dirs argument.")
        return

    
    adatas = {}
    # { 'uuid1': [df_from_h5ad, df_from_csv], 'uuid2': [...] }
    obs_dfs = {}
    
    for i, path in enumerate(additional_files_paths):
        file = path.split('/')[-1]
        # tis_id = additional_files_tissue_ids[i] # Unused in this snippet, but kept for context
        tis = additional_files_tissue_ids[i]
        uuid = tis_to_uuid[tis]
    
        if uuid not in obs_dfs:
            obs_dfs[uuid] = []
            
        if file.endswith('.h5ad'):
            print(f"----- Reading {file} -----")
            adata = sc.read_h5ad(path)
            adatas[file] = adata
            
            if 'cluster_cellcharter' in adata.obs.columns:
                df_h5ad = adata.obs[['cluster_cellcharter']].copy()
                df_h5ad.index.name = 'cell_id' # Standardize the index name for merging
                obs_dfs[uuid].append(df_h5ad)
                
        elif file == 'gene_panel.csv':
            # Skip this specific file
            pass
            
        elif file.endswith('.csv'):
            print(f"----- Reading {file} -----")
            df_csv = pd.read_csv(path)
            
            # We need to align these on cell_id. If cell_id is a column, make it the index.
            if 'cell_id' in df_csv.columns:
                df_csv = df_csv.set_index('cell_id')
                
            cols = [c for c in df_csv.columns if c != 'cell_id']
            if cols:
                df_csv = df_csv[cols].copy()
                df_csv.index.name = 'cell_id'
                obs_dfs[uuid].append(df_csv)
            
    
    # merge and save
    for uuid, dfs_list in obs_dfs.items():
        if not dfs_list:
            continue # Skip if no dataframes were found for this UUID
            
        merged_df = dfs_list[0]
        
        for df in dfs_list[1:]:
            merged_df = merged_df.join(df, how='outer') 
            
        out_dir = f'/home/workspace/{project_dir}/{uuid}'
        
        os.makedirs(out_dir, exist_ok=True)
        
        csv_out = os.path.join(out_dir, 'custom_labels.csv')
        
        merged_df.to_csv(csv_out)
        print(f"Saved merged labels for {uuid} to {csv_out}")
    
    
    base_config = {
        "output_dir": f"/home/workspace/{project_dir}_app_ready",
        "threads": 8,
        "tissues": [ ]
    }
    
    
    for tis, uuid in tis_to_uuid.items():
        base_config['tissues'].append(
            {
                "uuid": uuid,
                "tissueID": tis,
                "tissueType": None, # added later
                "chemistry": "Xenium",
                "description": "A set of tissues for testing purposes.",
                "input_dir": f"/home/workspace/{project_dir}/{uuid}",
                "labels": f"/home/workspace/{project_dir}/{uuid}/custom_labels.csv=cell_id",
                "cell_levels": args.cell_levels
            }
        )
    
    
    
    os.makedirs(base_config['output_dir'], exist_ok=True)
    with open(f"{base_config['output_dir']}/data-convert-config.json", 'w') as f:
            json.dump(base_config, f, indent=4)
    
    # print(f"python prep_xenium_data.py --config {base_config['output_dir']}/data-convert-config.json")


    ###########################


    bash_script = """
    eval "$(conda shell.bash hook)"
    bioformats2raw --help >/dev/null
    """
    try:
        subprocess.run(bash_script, shell=True, check=True, executable='/bin/bash')
    except subprocess.CalledProcessError:
        logger.error("Need to install bioformats2raw. Run `$ conda install -c ome bioformats2raw`")
        return

    try:
        with open(f"{base_config['output_dir']}/data-convert-config.json", 'r') as f:
            config = json.load(f)
    except Exception as e:
        logger.error(f"Failed to load config file: {e}")
        return

    output_dir = config.get("output_dir", "./output")
    os.makedirs(output_dir, exist_ok=True)
    threads = config.get("threads", 8)
    tissues = config.get("tissues", [])

    if not tissues:
        logger.warning("No tissues found in config file.")
        return

    logger.info(f"=== Starting Data Prep Pipeline for {len(tissues)} tissue(s) ===")
    # download_interaction_data(output_dir)

    tissue_set_metadata = {}

    def find_file(base, pattern):
        if not base or not os.path.exists(base): return None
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
        uuid = tissue.get("uuid")
        if not uuid:
            logger.error("Tissue configuration missing 'uuid'. Skipping.")
            continue
            
        logger.info(f"--- Processing Tissue: {uuid} ---")
        
        input_dir = tissue.get("input_dir")

        cells_zarr = tissue.get("cells_zarr") or find_file(input_dir, "cells.zarr.zip")
        transcripts_pq = tissue.get("transcripts_parquet") or find_file(input_dir, "transcripts.parquet")
        transcripts_zarr = tissue.get("transcripts_zarr_zip") or find_file(input_dir, "transcripts.zarr.zip")
        ome_tiff = tissue.get("ome_tiff") or find_file(input_dir, "*0000*.ome.tif*")
        gene_panel = tissue.get("gene_panel") or find_file(input_dir, "gene_panel.json")
        dataset_config = tissue.get("dataset_config") or find_file(input_dir, "dataset_config.json")
        
        labels_arg = tissue.get("labels")
        cell_levels = tissue.get("cell_levels")

        # process image first to create the master directory
        master_zarr_dir = os.path.join(output_dir, f"{uuid}-spatial-viz.zarr")
        
        if ome_tiff:
            process_image_and_metadata(uuid, ome_tiff, output_dir)
        else:
            # Failsafe: if there is no image, create the directory so cells/transcripts don't crash
            os.makedirs(master_zarr_dir, exist_ok=True)

        n_cells = 0

        # cells and transcripts inside the new master directory
        if cells_zarr:
            n_cells = generate_cell_info_zarr(uuid, cells_zarr, master_zarr_dir, labels_arg, cell_levels)

        if transcripts_pq:
            reformat_and_update_transcripts(uuid, transcripts_pq, transcripts_zarr, master_zarr_dir, threads)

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
                logger.warning(f"[{uuid}] Failed to parse species from {gene_panel}: {e}")
                
        if dataset_config and os.path.exists(dataset_config):
            # Target is directly inside the `.ome.zarr` directory
            target_dataset_config = os.path.join(master_zarr_dir, "dataset_config.json")
            shutil.copy2(dataset_config, target_dataset_config)

        formatted_n_cells = format_cell_count(n_cells)
        tissue_set_metadata[uuid] = {
            "tissueID": tissue.get("tissueID", "Unknown Tissue"),
            "tissueType": tissue_type,
            "chemistry": tissue.get("chemistry", "Unknown Platform"),
            "description": tissue.get("description", ""),
            "nCells": formatted_n_cells,
            "species": species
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