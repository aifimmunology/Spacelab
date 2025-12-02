import argparse
import zarr
import numpy as np
import subprocess
import os
import shutil
from collections import defaultdict
parser = argparse.ArgumentParser(description="Transform Xenium transcripts.zarr to zarr format for use in spatial dash app.")
parser.add_argument("-z", help="Path to transcripts.zarr.zip")
args = parser.parse_args()
print(args.z)
tz = zarr.open(args.z, mode='r')
# create output zarr store
new_path = args.z.replace('transcripts.zarr.zip', 'transformed_transcripts.zarr')
# check if the zarr already exists, delete and overwrite if yes
if os.path.exists(new_path):
    shutil.rmtree(new_path)
store = zarr.DirectoryStore(new_path)
zarr_root = zarr.group(store=store)
zarr_root.zgroup = {"zarr_format": 2}
positions_group = zarr_root.create_group('positions')
q_scores_group = zarr_root.create_group('q_scores')
# add attrs
gene_names = tz.attrs['gene_names']
positions_group.attrs.update(
    {'gene_names': gene_names, 
     'info': 'z.positions[i] contains flat array of x,y transcript coordinates, where i is the index of a gene in z.positions.attrs["gene_name"]'}
)
q_scores_group.attrs.update({'gene_names': gene_names})
print('Collecting all transcript positions in single pass...')
# collect all positions in a single pass through the data
gene_positions_dict = defaultdict(list)
q_scores_dict = defaultdict(list)
lvl = '0'  # the highest resolution level
for tile_idx, tile in enumerate(tz.grids[lvl]):
    print(f'Processing tile {tile_idx + 1} of {len(tz.grids[lvl])}')
    current_tile = tz.grids[lvl][tile]

    # read arrays 
    gene_identities = current_tile.gene_identity[:]
    locations = current_tile.location[:]
    q_scores = current_tile.quality_score[:, 0]

    # print array shapes on first tile
    if tile_idx == 0:
        print(f'gene_identities shape: {gene_identities.shape}')
        print(f'locations shape: {locations.shape}')
        print(f'locations dtype: {locations.dtype}')

    # flatten gene_identities if it's 2D
    if gene_identities.ndim == 2:
        gene_identities = gene_identities.flatten()

    # x,y coordinates (first 2 columns)
    location_coords = locations[:, :2]

    # unique gene indices in this tile
    unique_genes = np.unique(gene_identities)

    # process each gene in this tile
    for gene_idx in unique_genes:
        if gene_idx < len(gene_names):  
            gene_mask = gene_identities == gene_idx
            gene_coords = location_coords[gene_mask]
            gene_q_scores = q_scores[gene_mask]

            if gene_coords.size > 0:
                gene_positions_dict[gene_idx].extend(gene_coords.tolist())
                q_scores_dict[gene_idx].extend(gene_q_scores.tolist())

                
print('Creating zarr datasets...')
# datasets for each gene
for gene_idx in range(len(gene_names)):
    if gene_idx in gene_positions_dict:
        positions_data = np.array(gene_positions_dict[gene_idx], dtype=np.float32)
        q_scores_data = np.array(q_scores_dict[gene_idx], dtype=np.float16)
    else:
        positions_data = np.array([], dtype=np.float32).reshape(0, 2)
        q_scores_data = np.array([], dtype=np.float16).reshape(0, 2)

    positions_group.create_dataset(gene_idx, data=positions_data, chunks=True, compression='blosc')
    q_scores_group.create_dataset(gene_idx, data=q_scores_data, chunks=True, compression='blosc')

    if (gene_idx + 1) % 100 == 0:
        print(f'Created dataset for {gene_idx + 1} genes')
print('Done.')