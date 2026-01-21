/* eslint-disable no-restricted-globals */

export {};

// Web worker to process polygon geometry
// Exact logic replication of deckLayers.tsx for vertex downsampling

const ctx: Worker = self as any;

ctx.onmessage = (e: MessageEvent) => {
  const {
    polygonCoords,
    polygonOffset, // The stride of the source (huge) array
    resolutionLevel,
    separatedCellAnnotationsCodes,
  } = e.data;

  try {
    // resolutionLevel[0] is the target FLOAT count
    // resolutionLevel[1] is the step size
    const nVerts = resolutionLevel[0]; 
    const step = resolutionLevel[1];

    const result: Record<string, { 
      positions: Float32Array; 
      startIndices: Uint32Array; 
      length: number 
    }> = {};

    const transferList: ArrayBuffer[] = [];

    // Iterate over each annotation group
    const entries = Object.entries(separatedCellAnnotationsCodes as Record<string, number[]>);
    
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

        // --- NEW LOGIC START ---
        
        // Check if we are in "High" resolution mode.
        // If the target size (nVerts) equals the source size (polygonOffset),
        // we copy the raw data directly using .set() (much faster, exact copy).
        if (nVerts === polygonOffset) {
          // Create a view of the source data for this specific polygon
          const sourceView = polygonCoords.subarray(srcStart, srcStart + polygonOffset);
          // Copy directly into the destination buffer
          positions.set(sourceView, dstStart);
        } 
        else {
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

        // --- LOGIC END ---

        // Set the start index (Vertex Index) for this path
        startIndices[i] = i * vertexCountPerPoly;
      }

      // Sentinel value (total vertices)
      startIndices[numCells] = numCells * vertexCountPerPoly;

      result[key] = { positions, startIndices, length: numCells };
      
      transferList.push(positions.buffer);
      transferList.push(startIndices.buffer);
    }

    ctx.postMessage({ type: 'SUCCESS', payload: result }, { transfer: transferList });

  } catch (err) {
    console.error(err);
    ctx.postMessage({ type: 'ERROR', payload: 'Failed to process polygons' });
  }
};