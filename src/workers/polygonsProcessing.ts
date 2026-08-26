// Pure polygon-geometry processing used by polygons.worker.ts.
// Kept free of worker globals so it can be unit-tested directly.

export interface PolygonsInput {
  /** Flat [x0, y0, x1, y1, ...] vertex coordinates for ALL cells. */
  polygonCoords: Float32Array;
  /** The stride of the source array (floats per polygon). */
  polygonOffset: number;
  /** [target float count per polygon, source step size]. */
  resolutionLevel: [number, number];
  /** Cell indices bucketed by annotation code. */
  separatedCellAnnotationsCodes: Record<string, number[]>;
}

export interface PolygonsGroupResult {
  positions: Float32Array;
  startIndices: Uint32Array;
  length: number;
}

export function processPolygons({
  polygonCoords,
  polygonOffset,
  resolutionLevel,
  separatedCellAnnotationsCodes,
}: PolygonsInput): {
  result: Record<string, PolygonsGroupResult>;
  transferList: ArrayBuffer[];
} {
  // resolutionLevel[0] is the target FLOAT count
  // resolutionLevel[1] is the step size
  const nVerts = resolutionLevel[0];
  const step = resolutionLevel[1];

  const result: Record<string, PolygonsGroupResult> = {};
  const transferList: ArrayBuffer[] = [];

  // Iterate over each annotation group
  const entries = Object.entries(separatedCellAnnotationsCodes);

  for (const [key, indices] of entries) {
    const numCells = indices.length;
    if (numCells === 0) continue;

    // Create buffers
    const positions = new Float32Array(numCells * nVerts);

    // DeckGL startIndices expects VERTEX indices (floats / 2)
    const startIndices = new Uint32Array(numCells + 1);
    const vertexCountPerPoly = nVerts / 2;

    for (let i = 0; i < numCells; i++) {
      const originalCellIndex = indices[i];

      // Pointers
      const srcStart = originalCellIndex * polygonOffset;
      const dstStart = i * nVerts;

      // Check if we are in "High" resolution mode.
      // If the target size (nVerts) equals the source size (polygonOffset),
      // we copy the raw data directly using .set() (much faster, exact copy).
      if (nVerts === polygonOffset) {
        // Create a view of the source data for this specific polygon
        const sourceView = polygonCoords.subarray(srcStart, srcStart + polygonOffset);
        // Copy directly into the destination buffer
        positions.set(sourceView, dstStart);
      } else {
        // --- DOWNSAMPLING LOGIC (Low/Medium) ---

        // first point
        positions[dstStart] = polygonCoords[srcStart];
        positions[dstStart + 1] = polygonCoords[srcStart + 1];

        // middle points (Downsampling loop)
        let j = 2;
        // Ensure we don't read past the source polygon or write past the destination
        for (let k = step; j < nVerts - 2 && k < polygonOffset - 2; k += step, j += 2) {
          positions[dstStart + j] = polygonCoords[srcStart + k];
          positions[dstStart + j + 1] = polygonCoords[srcStart + k + 1];
        }

        // close polygon (Force the last point to match the first)
        positions[dstStart + nVerts - 2] = positions[dstStart];
        positions[dstStart + nVerts - 1] = positions[dstStart + 1];
      }

      // Set the start index (Vertex Index) for this path
      startIndices[i] = i * vertexCountPerPoly;
    }

    // Sentinel value (total vertices)
    startIndices[numCells] = numCells * vertexCountPerPoly;

    result[key] = { positions, startIndices, length: numCells };

    transferList.push(positions.buffer);
    transferList.push(startIndices.buffer);
  }

  return { result, transferList };
}
