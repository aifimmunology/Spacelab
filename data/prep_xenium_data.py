#!/usr/bin/env python3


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

import dask
import dask.array as da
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
    """Generates cells INSIDE the master OME-Zarr directory."""
    logger.info(f"[{uuid}] Generating cells inside master Zarr...")
    
    out_zarr_path = os.path.join(master_zarr_dir, "cells")
    
    if not cells_zarr_path or not os.path.exists(cells_zarr_path):
        logger.error(f"Missing {cells_zarr_path}. Cannot generate cells.")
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
        print(df.columns)
        
        if barcode_col not in df.columns:
            logger.error(f"Label file {path} must contain {barcode_col} column. Skipping.")

        labels_to_add = [col for col in df.columns if col != barcode_col]
        print(f'labels_to_add: {labels_to_add}')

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
            print(adata)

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
    
    transcripts_transformed = os.path.join(master_zarr_dir, "transcripts")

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
    Process custom merged TIFF to pure NGFF OME-Zarr using exact Dask slicing logic.
    """
    import dask
    import dask.array as da
    
    if not source_file_path or not os.path.exists(source_file_path):
        logger.error(f"[{uuid}] OME-TIFF source path missing: {source_file_path}")
        return

    # 1. EXTRACT DATA USING EXACT MATPLOTLIB SCRIPT LOGIC
    logger.info(f"[{uuid}] Opening {source_file_path} lazily...")
    
    thumbs = []
    vmaxes = []
    ome_xml_data = None
    
    try:
        with tifffile.TiffFile(source_file_path) as tif:
            if tif.is_ome:
                ome_xml_data = tif.ome_metadata
                
            series = tif.series[0]
            img = da.from_delayed(
                dask.delayed(series.asarray)(),
                shape=series.shape,
                dtype=series.dtype
            )
            
            if img.ndim == 2:
                img = img[None, :, :]
            elif img.ndim == 3 and img.shape[2] < img.shape[0]:
                img = img.transpose(2, 0, 1)

            num_channels = img.shape[0]
            logger.info(f"[{uuid}] Full image shape: {img.shape}. Computing thumbnails...")
            
            step = 50 
            
            def get_vmax(thumb_array):
                vmax = np.percentile(thumb_array, 99.5)
                # Hard failsafe to prevent Viv WebGL from crashing via division by zero
                if vmax <= 0: vmax = np.max(thumb_array)
                return vmax if vmax > 0 else 1.0

            for i in range(num_channels):
                logger.info(f"[{uuid}]   Processing Channel {i}...")
                thumb = img[i, ::step, ::step].compute()
                thumbs.append(thumb)
                vmaxes.append(get_vmax(thumb))
                
    except Exception as e:
        logger.error(f"[{uuid}] Failed to extract pixels via Dask: {e}")
        return

    # 2. GENERATE THUMBNAIL PNG
    thumb_img = None
    if thumbs:
        try:
            height, width = thumbs[0].shape
            base_rgb = np.zeros((height, width, 3), dtype=np.float32)

            # Map the first 3 channels to RGB for the thumbnail preview
            if len(thumbs) > 0:
                base_rgb[:, :, 2] = np.clip(thumbs[0] / vmaxes[0], 0, 1) # Blue
            if len(thumbs) > 1:
                base_rgb[:, :, 1] = np.clip(thumbs[1] / vmaxes[1], 0, 1) # Green
            if len(thumbs) > 2:
                red_sum = np.zeros((height, width), dtype=np.float32)
                red_vmax_sum = 0
                for i in range(2, len(thumbs)):
                    red_sum += thumbs[i]
                    red_vmax_sum += vmaxes[i]
                red_vmax = red_vmax_sum / (len(thumbs) - 2) if (len(thumbs) - 2) > 0 else 1
                base_rgb[:, :, 0] = np.clip(red_sum / red_vmax, 0, 1) # Red

            final_uint8 = (base_rgb * 255).astype(np.uint8)
            thumb_img = Image.fromarray(final_uint8)
        except Exception as e:
            logger.warning(f"[{uuid}] Failed to generate colorful thumbnail: {e}")

    # 3. EXTRACT CHANNEL NAMES FROM MERGED XML
    channel_names = []
    if ome_xml_data:
        try:
            root = ET.fromstring(ome_xml_data)
            namespace = {'ome': 'http://www.openmicroscopy.org/Schemas/OME/2016-06'}
            channels = root.findall('.//ome:Channel', namespace)
            for ch in channels:
                name = ch.attrib.get('Name') or ch.attrib.get('ID')
                channel_names.append(name)
        except Exception as e:
            logger.warning(f"[{uuid}] Failed to parse XML channel names: {e}")

    # 4. RUN BIOFORMATS2RAW TO GENERATE ZARR PYRAMIDS
    zarr_out = f"{uuid}-spatial-viz.zarr"
    zarr_out_path = os.path.join(target_dir, zarr_out)

    if os.path.exists(zarr_out_path):
        shutil.rmtree(zarr_out_path)

    logger.info(f"[{uuid}] Starting bioformats2raw conversion...")
    bash_script = f"""
    cd "{target_dir}"
    eval "$(conda shell.bash hook)"
    bioformats2raw "{source_file_path}" {zarr_out} --max-workers 8 -p
    """
    try:
        subprocess.run(bash_script, shell=True, check=True, executable='/bin/bash')
    except subprocess.CalledProcessError as e:
        logger.error(f"[{uuid}] bioformats2raw failed: {e}")
        return

    # 5. INJECT PERFECT ZATTRS & THUMBNAIL
    zattrs_path = os.path.join(zarr_out_path, "0", ".zattrs")
    DEFAULT_HEX_COLORS = ["001AFF", "00FF00", "FF0000", "FFFF00", "00FFFF", "FF00FF"]

    if os.path.exists(zattrs_path):
        try:
            with open(zattrs_path, "r") as f:
                zattrs = json.load(f)
            
            omero_channels = []
            for i in range(len(thumbs)):
                hex_color = DEFAULT_HEX_COLORS[i % len(DEFAULT_HEX_COLORS)]
                ch_name = channel_names[i] if i < len(channel_names) else f"Channel {i}"
                
                # The holy grail: the EXACT vmax that made your plot look perfect
                win_end = float(vmaxes[i])
                
                omero_channels.append({
                    "active": True,
                    "coefficient": 1.0,
                    "color": hex_color,
                    "family": "linear",
                    "inverted": False,
                    "label": ch_name,
                    "window": {
                        "min": 0,
                        "max": 65535, # Gives you total slider freedom in React
                        "start": 0,
                        "end": win_end # Perfect default contrast based on your Dask math
                    }
                })
            
            zattrs["omero"] = {
                "version": "0.4",
                "name": "Tissue Image",
                "channels": omero_channels
            }
            
            with open(zattrs_path, "w") as f:
                json.dump(zattrs, f, indent=4)
                
            logger.info(f"[{uuid}] Successfully injected precision .zattrs metadata.")
            
            if thumb_img is not None:
                thumb_path = os.path.join(zarr_out_path, "thumbnail.png")
                thumb_img.save(thumb_path)

            ome_dir = os.path.join(zarr_out_path, "OME")
            if os.path.exists(ome_dir):
                shutil.rmtree(ome_dir)

        except Exception as e:
            logger.error(f"[{uuid}] Failed to inject metadata: {e}")





def main():
    parser = argparse.ArgumentParser(description="Spatial Transcriptomics Data Prep CLI")
    parser.add_argument("-u", "--uuids", nargs='+', required=False, help="list of uuids to xenium run output directories")

    parser.add_argument("-t", "--tissue-ids", nargs='+', required=False, help="list of tissue IDs (batch IDs)")
    parser.add_argument("-d", "--dirs", nargs='+', required=False, help="list of directories containing xenium run output")
    parser.add_argument("-c", "--cellcharter", nargs='+', required=False, help="list of paths to cellcharter h5ad files")
    parser.add_argument("-l", "--cell-labels", required=False, help="path to celltypist (or custom) CSV file in format /path/=cell_id")
    parser.add_argument("-g", "--gene-panel", nargs='+', required=False, help="list of paths to gene panel json files")
    parser.add_argument("-i", "--ome-tiff-image", nargs='+', required=False, help="list of paths to custom ome-tiff images")
    parser.add_argument("--skip-tiff-processing", action='store_true', required=False, help="skips the processing of the ome-tiff images.  use if the images have already been processed")
    parser.add_argument("--cell-levels", nargs='+', required=False, help="list of cell level names (ex: aifi_l1 aifi_l2 aifi_l3) must be in --cell-labels")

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
        additional_files_paths = args.cellcharter + list(args.cell_labels.split('=')[0]) + args.gene_panel
        tis_to_uuid = dict(zip(additional_files_tissue_ids, uuids))

    else:
        logger.error("Must provide either --uuids or --dirs argument.")
        return

    
    adatas = {}
    # { 'uuid1': [df_from_h5ad, df_from_csv], 'uuid2': [...] }
    obs_dfs = {}
    
    t = 0 # tissue looper
    for i, path in enumerate(additional_files_paths):
        file = path.split('/')[-1]
        if not args.tissue_ids:
            tis = additional_files_tissue_ids[i]
        else:
            tis = args.tissue_ids[t]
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

            t += 1
            
    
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
                "input_dir": f"/home/workspace/{project_dir}/{uuid}" if args.uuids else args.dirs[0],
                "labels": f"/home/workspace/{project_dir}/{uuid}/custom_labels.csv=cell_id",
                "cell_levels": args.cell_levels,
                "ome_tiff_image": args.ome_tiff_image if args.ome_tiff_image else None
            }
        )
    
    
    
    os.makedirs(base_config['output_dir'], exist_ok=True)
    with open(f"{base_config['output_dir']}/data-convert-config.json", 'w') as f:
            json.dump(base_config, f, indent=4)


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
        
        labels_arg = tissue.get("labels") if not args.cell_labels else args.cell_labels
        cell_levels = tissue.get("cell_levels")

        # process image first to create the master directory
        master_zarr_dir = os.path.join(output_dir, f"{uuid}-spatial-viz.zarr")
        
        if ome_tiff and not args.skip_tiff_processing:
            process_image_and_metadata(uuid, ome_tiff, output_dir)
        else:
            # Failsafe: if there is no image, create the directory so cells/transcripts don't crash
            os.makedirs(master_zarr_dir, exist_ok=True)

        n_cells = 0

        # cells and transcripts inside the new master directory
        print(f"cells_zarr: {cells_zarr}")
        print(f"transcripts_pq: {transcripts_pq}")
        print(f"transcripts_zarr: {transcripts_zarr}")
        print(f"master_zarr_dir: {master_zarr_dir}")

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