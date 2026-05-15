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
export async function makeBlendedHeatmapPolygons(ROOT_URL: string, feature: string, heatmapGridSize: number = 30, selectedDatasetUUID: string | null): Promise<Uint32Array> {
    const basePath = `${ROOT_URL}/${selectedDatasetUUID}-spatial-viz.zarr/transformed_transcripts.zarr/density/gene`;

    // 1. Fetch Attributes
    const attrsResponse = await fetch(`${basePath}/.zattrs`);
    if (!attrsResponse.ok) throw new Error("Failed to fetch Zarr attributes");
    const attrs: DensityGeneAttrs = await attrsResponse.json();

    const origin_x = attrs.origin.x;
    const origin_y = attrs.origin.y;
    const n_grid_rows = attrs.rows;
    const n_grid_cols = attrs.cols;

    // Calculate grid multiplier for aggregation
    const multiplier = heatmapGridSize / 10;
    const new_rows = Math.ceil(n_grid_rows / multiplier);
    const new_cols = Math.ceil(n_grid_cols / multiplier);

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
    // 4. FETCH EXACT SLICE OF `indices`
    // ---------------------------------------------------------
    const global_start_idx = indptr_for_this_gene[0];
    const global_end_idx = indptr_for_this_gene[indptr_for_this_gene.length - 1];

    const indicesStore = new zarr.FetchStore(`${basePath}/indices`);
    const indicesArr = await zarr.open(indicesStore, { kind: 'array' });

    const indicesChunk = await zarr.get(indicesArr, [zarr.slice(global_start_idx, global_end_idx)]);
    const indices_for_this_gene = indicesChunk.data as Int32Array;

    // ---------------------------------------------------------
    // 5. Aggregate Active Cells
    // ---------------------------------------------------------
    const activeCells = new Uint8Array(new_rows * new_cols);

    for (let row = 0; row < n_grid_rows; row++) {
        const start_idx = indptr_for_this_gene[row];
        const end_idx = indptr_for_this_gene[row + 1];

        if (start_idx !== end_idx) {
            for (let data_idx = start_idx; data_idx < end_idx; data_idx++) {
                const local_idx = data_idx - global_start_idx;
                const col = indices_for_this_gene[local_idx];

                const new_row = Math.floor(row / multiplier);
                const new_col = Math.floor(col / multiplier);

                // Mark this scaled tile as having at least one transcript
                activeCells[new_row * new_cols + new_col] = 1;
            }
        }
    }

    // ---------------------------------------------------------
    // 6. Build the Flat Typed Array in strict grid order
    // ---------------------------------------------------------
    const polygon_dims = [];

    for (let r = 0; r < new_rows; r++) {
        const y1 = Math.floor(r * heatmapGridSize + origin_y) * omeTiffScaleFactor;
        const y2 = y1 + heatmapGridSize * omeTiffScaleFactor;

        for (let c = 0; c < new_cols; c++) {
            if (activeCells[r * new_cols + c] === 1) {
                const x1 = Math.floor(c * heatmapGridSize + origin_x) * omeTiffScaleFactor;
                const x2 = x1 + heatmapGridSize * omeTiffScaleFactor;

                polygon_dims.push(x1, y1, x2, y1, x2, y2, x1, y2, x1, y1);
            }
        }
    }

    return new Uint32Array(polygon_dims);
}

export async function getTranscriptCounts(
    ROOT_URL: string, feature: string, capMax: number, targetMax: number = 10, heatmapGridSize: number = 30, selectedDatasetUUID: string | null,
): Promise<Uint8Array> {
    const basePath = `${ROOT_URL}/${selectedDatasetUUID}-spatial-viz.zarr/transformed_transcripts.zarr/density/gene`;

    // 1. Fetch Attributes
    const attrsResponse = await fetch(`${basePath}/.zattrs`);
    if (!attrsResponse.ok) throw new Error("Failed to fetch Zarr attributes");
    const attrs: DensityGeneAttrs = await attrsResponse.json();

    const n_grid_rows = attrs.rows;
    const n_grid_cols = attrs.cols;

    // Calculate grid multiplier for aggregation
    const multiplier = heatmapGridSize / 10;
    const new_rows = Math.ceil(n_grid_rows / multiplier);
    const new_cols = Math.ceil(n_grid_cols / multiplier);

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
    // 4. FETCH EXACT SLICE OF `data` AND `indices`
    // ---------------------------------------------------------
    const global_start_idx = indptr_for_this_gene[0];
    const global_end_idx = indptr_for_this_gene[indptr_for_this_gene.length - 1];

    const dataStore = new zarr.FetchStore(`${basePath}/data`);
    const dataArr = await zarr.open(dataStore, { kind: 'array' });
    const dataChunk = await zarr.get(dataArr, [zarr.slice(global_start_idx, global_end_idx)]);

    const indicesStore = new zarr.FetchStore(`${basePath}/indices`);
    const indicesArr = await zarr.open(indicesStore, { kind: 'array' });
    const indicesChunk = await zarr.get(indicesArr, [zarr.slice(global_start_idx, global_end_idx)]);
    const indices_for_this_gene = indicesChunk.data as Int32Array;

    // ---------------------------------------------------------
    // 5. Aggregate Raw Counts into New Grid
    // ---------------------------------------------------------
    const denseRawCounts = new Uint32Array(new_rows * new_cols);

    for (let row = 0; row < n_grid_rows; row++) {
        const start_idx = indptr_for_this_gene[row];
        const end_idx = indptr_for_this_gene[row + 1];

        if (start_idx !== end_idx) {
            for (let data_idx = start_idx; data_idx < end_idx; data_idx++) {
                const local_idx = data_idx - global_start_idx;
                const col = indices_for_this_gene[local_idx];

                // @ts-ignore - TypeScript doesn't know the array type
                const count = dataChunk.data[local_idx];

                const new_row = Math.floor(row / multiplier);
                const new_col = Math.floor(col / multiplier);

                // Sum the counts into the aggregated grid cell
                denseRawCounts[new_row * new_cols + new_col] += count;
            }
        }
    }

    // ---------------------------------------------------------
    // 6. Normalize non-zero aggregated counts
    // ---------------------------------------------------------
    const sparseRawCounts = [];
    for (let i = 0; i < denseRawCounts.length; i++) {
        if (denseRawCounts[i] > 0) {
            sparseRawCounts.push(denseRawCounts[i]);
        }
    }

    const normalizedSparse = normalizeCountsToBins(new Uint32Array(sparseRawCounts), targetMax, capMax);

    // ---------------------------------------------------------
    // 7. Reconstruct Final Dense Array (+1 shift for valid tiles)
    // ---------------------------------------------------------
    const denseCounts = new Uint8Array(new_rows * new_cols);
    let sparseIdx = 0;

    for (let i = 0; i < denseRawCounts.length; i++) {
        if (denseRawCounts[i] > 0) {
            denseCounts[i] = normalizedSparse[sparseIdx] + 1;
            sparseIdx++;
        }
    }

    return denseCounts;
}

/**
 * Normalizes an array of raw counts into discrete integer bins [0 to targetMax].
 * @param counts The raw density counts (from getTranscriptCounts)
 * @param targetMax The maximum bin value (e.g., 25)
 * @param capMax (Optional) A hard cutoff for the maximum count to prevent outliers from washing out the data.
 * @param useLog (Optional) Applies a log1p transformation to handle zero-inflated, highly skewed distributions.
 */
export function normalizeCountsToBins(
    counts: Uint32Array,
    targetMax: number = 25,
    capMax?: number,
    useLog: boolean = true
): Uint8Array {
    const length = counts.length;
    const binned = new Uint8Array(length);

    if (length === 0) return binned;

    // Use a Float64Array to store intermediate transformed values
    const transformed = new Float64Array(length);

    let min = Infinity;
    let max = -Infinity;

    for (let i = 0; i < length; i++) {
        let val = counts[i];

        // Clamp the raw value first if a cap is provided
        if (capMax !== undefined && val > capMax) {
            val = capMax;
        }

        // Apply log1p transformation: Math.log(val + 1)
        const transformedVal = useLog ? Math.log1p(val) : val;
        transformed[i] = transformedVal;

        if (transformedVal < min) min = transformedVal;
        if (transformedVal > max) max = transformedVal;
    }

    // Edge case: if min and max are the same, everything is the same value
    if (max === min) {
        binned.fill(0);
        return binned;
    }

    // 2. Scale and bin the transformed data
    for (let i = 0; i < length; i++) {
        const val = transformed[i];

        // Min-Max normalization formula, scaled to targetMax
        const normalizedFloat = ((val - min) / (max - min)) * targetMax;

        // Round to the nearest integer to create discrete bins
        binned[i] = Math.round(normalizedFloat);
    }

    return binned;
}


export function generateBlendedHeatmapColors(rows: number = 25, cols: number = 25): Uint8Array {
    // Define colors to use at each corner of the grid
    const topLeft: [number, number, number] = [0, 0, 0];           // dark grey
    const topRight: [number, number, number] = [106, 0, 255];     // purple
    const bottomLeft: [number, number, number] = [0, 255, 0];      // green
    const bottomRight: [number, number, number] = [255, 255, 0];   // yellow
    // Allocate a flat Uint8Array for the grid (rows * cols * 3 channels)
    const gradient = new Uint8Array(rows * cols * 3);

    // Generate a bilinear interpolation for each cell of the grid
    for (let i = 0; i < rows; i++) {
        for (let j = 0; j < cols; j++) {
            const u = j / (cols - 1);
            const v = i / (rows - 1);

            // Calculate the base index in the flat array for this [i, j] pixel
            const pixelIndex = (i * cols + j) * 3;

            // Apply bilinear interpolation to each channel: R=0, G=1, B=2
            for (let c = 0; c < 3; c++) {
                const topBlend = (1 - u) * topLeft[c] + u * topRight[c];
                const bottomBlend = (1 - u) * bottomLeft[c] + u * bottomRight[c];
                const color = (1 - v) * topBlend + v * bottomBlend;

                // Math.round replicates numpy's astype(np.uint8) casting behavior
                gradient[pixelIndex + c] = Math.round(color);
            }
        }
    }

    return gradient;
}