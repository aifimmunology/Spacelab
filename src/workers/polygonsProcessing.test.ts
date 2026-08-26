import { describe, it, expect } from 'vitest';
import { processPolygons } from './polygonsProcessing';

// Build a source buffer of `numPolys` polygons, each with `stride` floats,
// filled with recognizable values: polygon p, float f → p * 1000 + f.
function makeCoords(numPolys: number, stride: number): Float32Array {
  const out = new Float32Array(numPolys * stride);
  for (let p = 0; p < numPolys; p++) {
    for (let f = 0; f < stride; f++) {
      out[p * stride + f] = p * 1000 + f;
    }
  }
  return out;
}

describe('processPolygons', () => {
  it('copies polygons exactly in high-resolution mode (nVerts === stride)', () => {
    const stride = 8; // 4 vertices per polygon
    const coords = makeCoords(3, stride);
    const { result } = processPolygons({
      polygonCoords: coords,
      polygonOffset: stride,
      resolutionLevel: [stride, 1],
      separatedCellAnnotationsCodes: { 0: [0, 2] },
    });

    const group = result[0];
    expect(group.length).toBe(2);
    // polygon 0 then polygon 2, verbatim
    expect(Array.from(group.positions.slice(0, stride))).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(Array.from(group.positions.slice(stride))).toEqual([
      2000, 2001, 2002, 2003, 2004, 2005, 2006, 2007,
    ]);
  });

  it('builds vertex startIndices with a sentinel total', () => {
    const stride = 8;
    const coords = makeCoords(4, stride);
    const { result } = processPolygons({
      polygonCoords: coords,
      polygonOffset: stride,
      resolutionLevel: [stride, 1],
      separatedCellAnnotationsCodes: { a: [0, 1, 2] },
    });

    // 8 floats → 4 vertices per polygon
    expect(Array.from(result.a.startIndices)).toEqual([0, 4, 8, 12]);
  });

  it('downsamples with the given step and closes the ring', () => {
    const stride = 16; // 8 source vertices
    const nVerts = 8; // 4 output vertices
    const step = 4; // every 2nd source vertex
    const coords = makeCoords(1, stride);
    const { result } = processPolygons({
      polygonCoords: coords,
      polygonOffset: stride,
      resolutionLevel: [nVerts, step],
      separatedCellAnnotationsCodes: { 0: [0] },
    });

    const pos = Array.from(result[0].positions);
    // first point copied
    expect(pos.slice(0, 2)).toEqual([0, 1]);
    // middle points sampled at k=4, 8 (j stops before nVerts-2)
    expect(pos.slice(2, 4)).toEqual([4, 5]);
    expect(pos.slice(4, 6)).toEqual([8, 9]);
    // ring closed: last vertex equals the first
    expect(pos.slice(6, 8)).toEqual([0, 1]);
  });

  it('is deterministic', () => {
    const stride = 16;
    const coords = makeCoords(5, stride);
    const input = {
      polygonCoords: coords,
      polygonOffset: stride,
      resolutionLevel: [8, 4] as [number, number],
      separatedCellAnnotationsCodes: { 0: [0, 3], 1: [1, 2, 4] },
    };
    const a = processPolygons({ ...input, polygonCoords: coords.slice() });
    const b = processPolygons({ ...input, polygonCoords: coords.slice() });
    for (const key of ['0', '1']) {
      expect(Array.from(a.result[key].positions)).toEqual(Array.from(b.result[key].positions));
      expect(Array.from(a.result[key].startIndices)).toEqual(
        Array.from(b.result[key].startIndices),
      );
    }
  });

  it('skips empty annotation groups and lists all buffers for transfer', () => {
    const stride = 8;
    const coords = makeCoords(2, stride);
    const { result, transferList } = processPolygons({
      polygonCoords: coords,
      polygonOffset: stride,
      resolutionLevel: [stride, 1],
      separatedCellAnnotationsCodes: { 0: [0], 1: [], 2: [1] },
    });

    expect(Object.keys(result).sort()).toEqual(['0', '2']);
    // positions + startIndices per non-empty group
    expect(transferList).toHaveLength(4);
    expect(transferList).toContain(result[0].positions.buffer);
    expect(transferList).toContain(result[2].startIndices.buffer);
  });
});
