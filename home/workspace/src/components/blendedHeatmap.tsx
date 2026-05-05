import * as zarr from 'zarrita';
import { omeTiffScaleFactor } from '../config/constants';

interface Origin {
    x: number;
    y: number;
}

interface DensityGeneAttrs {
    origin: Origin;
    gene_names: string[];
    rows: number;
    cols: number;
}

/**
 * Fetches CSR data from a Zarr store and generates flat polygon coordinates for Deck.gl
 */
export async function makeBlendedHeatmapPolygons(ROOT_URL: string, feature: string): Promise<Uint32Array> {
    const grid_size = 10;
    const basePath = `${ROOT_URL}/transformed_transcripts.zarr/density/gene`;

    // 1. Fetch Attributes
    const attrsResponse = await fetch(`${basePath}/.zattrs`);
    if (!attrsResponse.ok) throw new Error("Failed to fetch Zarr attributes");
    const attrs: DensityGeneAttrs = await attrsResponse.json();

    const origin_x = attrs.origin.x;
    const origin_y = attrs.origin.y;
    const n_grid_rows = attrs.rows;
    const n_grid_cols = attrs.cols;

    // 2. Find Gene Index & Row Boundaries
    const gene_index = attrs.gene_names.indexOf(feature);
    if (gene_index === -1) {
        throw new Error(`Feature '${feature}' not found in gene_names array.`);
    }

    const start_row = gene_index * n_grid_rows;
    const end_row = (gene_index + 1) * n_grid_rows;

    // ---------------------------------------------------------
    // 3. FETCH EXACT SLICE OF `indptr`
    // ---------------------------------------------------------
    const indptrStore = new zarr.FetchStore(`${basePath}/indptr`);
    const indptrArr = await zarr.open(indptrStore, { kind: 'array' });

    // Use zarr.slice to only download the chunk for this gene
    const indptrChunk = await zarr.get(indptrArr, [zarr.slice(start_row, end_row + 1)]);
    const indptr_for_this_gene = indptrChunk.data as Int32Array;

    // ---------------------------------------------------------
    // 4. FETCH EXACT SLICE OF `indices`
    // ---------------------------------------------------------
    const global_start_idx = indptr_for_this_gene[0];
    const global_end_idx = indptr_for_this_gene[indptr_for_this_gene.length - 1];

    const indicesStore = new zarr.FetchStore(`${basePath}/indices`);
    const indicesArr = await zarr.open(indicesStore, { kind: 'array' });

    const indicesChunk = await zarr.get(indicesArr, [zarr.slice(global_start_idx, global_end_idx)]);
    const indices_for_this_gene = indicesChunk.data as Int32Array;

    // ---------------------------------------------------------
    // 5. Build the Flat Typed Array (ROTATED 90° CLOCKWISE)
    // ---------------------------------------------------------

    const num_polygons = indices_for_this_gene.length;
    const polygon_dims = new Uint32Array(num_polygons * 10);
    let offset = 0;

    for (let row = 0; row < n_grid_rows; row++) {
        const start_idx = indptr_for_this_gene[row];
        const end_idx = indptr_for_this_gene[row + 1];

        if (start_idx !== end_idx) {

            // --- Y CALCULATION (Moved outside inner loop for performance) ---
            // Assuming Y points DOWN (Orthographic / standard screen coordinates)
            const y1 = Math.floor(row * grid_size + origin_y) * omeTiffScaleFactor;
            const y2 = y1 + grid_size * omeTiffScaleFactor;

            /* * If your Deck.gl Y-axis points UP (like Web Mercator / MapView), 
             * comment out the Y above and use this instead:
             * const y1 = Math.floor((n_grid_rows - 1 - row) * grid_size + origin_y);
             * const y2 = y1 + grid_size;
             */

            for (let data_idx = start_idx; data_idx < end_idx; data_idx++) {
                const local_idx = data_idx - global_start_idx;
                const current_col = indices_for_this_gene[local_idx];

                // --- X CALCULATION (Moved inside inner loop) ---
                // Assuming Y points DOWN, X must be inverted and shifted to rotate 90° CW
                const x1 = Math.floor(current_col * grid_size + origin_x) * omeTiffScaleFactor;
                const x2 = x1 + grid_size * omeTiffScaleFactor;

                /* * If your Deck.gl Y-axis points UP, comment out the X above and use:
                 * const x1 = Math.floor(current_col * grid_size + origin_x);
                 * const x2 = x1 + grid_size;
                 */

                // Write the 10 coordinates starting at the current offset
                polygon_dims.set([x1, y1, x2, y1, x2, y2, x1, y2, x1, y1], offset);
                offset += 10;
            }
        }
    }

    return polygon_dims;
}



export async function getTranscriptCounts(ROOT_URL: string, feature: string = 'ACTA2'): Promise<Uint32Array> {
    const basePath = `${ROOT_URL}/transformed_transcripts.zarr/density/gene`;

    // 1. Fetch Attributes
    const attrsResponse = await fetch(`${basePath}/.zattrs`);
    if (!attrsResponse.ok) throw new Error("Failed to fetch Zarr attributes");
    const attrs: DensityGeneAttrs = await attrsResponse.json();

    const n_grid_rows = attrs.rows;

    // 2. Find Gene Index & Row Boundaries
    const gene_index = attrs.gene_names.indexOf(feature);
    if (gene_index === -1) {
        throw new Error(`Feature '${feature}' not found in gene_names array.`);
    }

    const start_row = gene_index * n_grid_rows;
    const end_row = (gene_index + 1) * n_grid_rows;

    // ---------------------------------------------------------
    // 3. FETCH EXACT SLICE OF `indptr`
    // ---------------------------------------------------------
    const indptrStore = new zarr.FetchStore(`${basePath}/indptr`);
    const indptrArr = await zarr.open(indptrStore, { kind: 'array' });

    const indptrChunk = await zarr.get(indptrArr, [zarr.slice(start_row, end_row + 1)]);
    const indptr_for_this_gene = indptrChunk.data as Int32Array;

    // ---------------------------------------------------------
    // 4. FETCH EXACT SLICE OF `data`
    // ---------------------------------------------------------
    const global_start_idx = indptr_for_this_gene[0];
    const global_end_idx = indptr_for_this_gene[indptr_for_this_gene.length - 1];

    const dataStore = new zarr.FetchStore(`${basePath}/data`);
    const dataArr = await zarr.open(dataStore, { kind: 'array' });

    // Only download the subset of counts relevant to this gene
    const dataChunk = await zarr.get(dataArr, [zarr.slice(global_start_idx, global_end_idx)]);

    // Cast to Uint32Array (or Float32Array, depending on how your counts are stored)
    return dataChunk.data as Uint32Array;
}