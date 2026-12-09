import { describe, it, expect } from 'vitest';
import {
  initGeometry,
  buildCellGroup,
  buildBinary,
  deriveCenters,
  buildGrid,
  queryGrid,
  geomBytes,
  evictGeometries,
  pointInRing,
  selectCellsInRing,
  selectCellsAlongPath,
  type GeomCache,
} from './polygonsProcessing';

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

// A tiny square polygon (4 vertices, stride 8) centered at (cx, cy).
function squareAt(cx: number, cy: number, half = 1): number[] {
  return [cx - half, cy - half, cx + half, cy - half, cx + half, cy + half, cx - half, cy + half];
}

// Geometry + groups in one call: the worker's INIT followed by SET_GROUPS.
function setup(coords: Float32Array, stride: number, groups: Record<string, number[]> | 'all') {
  const geom = initGeometry('test-uuid', coords, stride);
  return { geom, groups: buildCellGroup(groups, geom.nCells) };
}

describe('buildBinary', () => {
  it('copies a closed polygon byte-for-byte in high-resolution mode', () => {
    // Stored rings repeat vertex 0 at the end, which is the real-data shape.
    const stride = 8; // 4 stored points, 3 distinct
    const coords = new Float32Array([
      ...[0, 1, 2, 3, 4, 5, 0, 1],
      ...[10, 11, 12, 13, 14, 15, 10, 11],
    ]);
    const { geom, groups } = setup(coords, stride, { 0: [0, 1] });
    const { result } = buildBinary(geom, groups, [stride, 2], null);

    const group = result[0];
    expect(group.length).toBe(2);
    expect(Array.from(group.positions.slice(0, stride))).toEqual([0, 1, 2, 3, 4, 5, 0, 1]);
    expect(Array.from(group.positions.slice(stride))).toEqual([10, 11, 12, 13, 14, 15, 10, 11]);
    expect(Array.from(group.cellIndices)).toEqual([0, 1]);
  });

  it('closes the ring even when the source polygon is not closed', () => {
    // An unclosed source would otherwise draw with a visible gap. The final
    // point is overwritten rather than appended, so the buffer stays uniform.
    const stride = 8;
    const coords = makeCoords(1, stride); // 0..7, last point (6,7) != first (0,1)
    const { geom, groups } = setup(coords, stride, { 0: [0] });
    const { result } = buildBinary(geom, groups, [stride, 2], null);

    const pos = Array.from(result[0].positions);
    expect(pos.slice(0, 6)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(pos.slice(6, 8)).toEqual([0, 1]);
  });

  it('builds vertex startIndices with a sentinel total', () => {
    const stride = 8;
    const coords = makeCoords(4, stride);
    const { geom, groups } = setup(coords, stride, { a: [0, 1, 2] });
    const { result } = buildBinary(geom, groups, [stride, 2], null);

    // 8 floats → 4 vertices per polygon
    expect(Array.from(result.a.startIndices)).toEqual([0, 4, 8, 12]);
  });

  it('downsamples with the given step and closes the ring', () => {
    const stride = 16; // 8 source vertices
    const nVerts = 8; // 4 output vertices
    const step = 4; // every 2nd source vertex
    const coords = makeCoords(1, stride);
    const { geom, groups } = setup(coords, stride, { 0: [0] });
    const { result } = buildBinary(geom, groups, [nVerts, step], null);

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
    const groupSpec = { 0: [0, 3], 1: [1, 2, 4] };
    const a = setup(coords.slice(), stride, groupSpec);
    const b = setup(coords.slice(), stride, groupSpec);
    const ra = buildBinary(a.geom, a.groups, [8, 4], null).result;
    const rb = buildBinary(b.geom, b.groups, [8, 4], null).result;
    for (const key of ['0', '1']) {
      expect(Array.from(ra[key].positions)).toEqual(Array.from(rb[key].positions));
      expect(Array.from(ra[key].startIndices)).toEqual(Array.from(rb[key].startIndices));
      expect(Array.from(ra[key].cellIndices)).toEqual(Array.from(rb[key].cellIndices));
    }
  });

  it('skips empty annotation groups and lists all buffers for transfer', () => {
    const stride = 8;
    const coords = makeCoords(2, stride);
    const { geom, groups } = setup(coords, stride, { 0: [0], 1: [], 2: [1] });
    const { result, transferList } = buildBinary(geom, groups, [stride, 1], null);

    expect(Object.keys(result).sort()).toEqual(['0', '2']);
    // positions + startIndices + cellIndices per non-empty group
    expect(transferList).toHaveLength(6);
    expect(transferList).toContain(result[0].positions.buffer);
    expect(transferList).toContain(result[2].startIndices.buffer);
    expect(transferList).toContain(result[2].cellIndices.buffer);
  });

  it("builds every cell in one group for the 'all' sentinel", () => {
    const stride = 8;
    const coords = makeCoords(3, stride);
    const { geom, groups } = setup(coords, stride, 'all');
    const { result } = buildBinary(geom, groups, [stride, 1], null);

    expect(Object.keys(result)).toEqual(['0']);
    expect(result[0].length).toBe(3);
    expect(Array.from(result[0].cellIndices)).toEqual([0, 1, 2]);
  });

  it('culls to the view bounds and keeps cellIndices pointing at original cells', () => {
    const stride = 8;
    // cells at x = 0, 10, 20, 30 (y = 0)
    const coords = new Float32Array(
      [squareAt(0, 0), squareAt(10, 0), squareAt(20, 0), squareAt(30, 0)].flat(),
    );
    const { geom, groups } = setup(coords, stride, 'all');
    const { result } = buildBinary(geom, groups, [stride, 1], [5, -5, 25, 5]);

    // only the cells centered at 10 and 20 are inside the rect
    expect(result[0].length).toBe(2);
    expect(Array.from(result[0].cellIndices).sort((a, b) => a - b)).toEqual([1, 2]);
  });

  it('builds one bbox center per cell in points mode, grouped and culled', () => {
    const stride = 8;
    const coords = new Float32Array(
      [squareAt(0, 0), squareAt(10, 2), squareAt(20, 4), squareAt(30, 6)].flat(),
    );
    const { geom, groups } = setup(coords, stride, { a: [0, 2], b: [1, 3] });
    const { result, transferList } = buildBinary(geom, groups, [stride, 1], null, true, true);

    expect(result.a.points).toBe(true);
    expect(result.a.indices).toBeUndefined(); // triangulate is ignored for points
    expect(Array.from(result.a.positions)).toEqual([0, 0, 20, 4]);
    expect(Array.from(result.a.cellIndices)).toEqual([0, 2]);
    expect(Array.from(result.b.positions)).toEqual([10, 2, 30, 6]);
    expect(Array.from(result.b.startIndices)).toEqual([0, 1, 2]);
    expect(transferList).toHaveLength(6);

    const culled = buildBinary(geom, groups, [stride, 1], [5, -5, 25, 5], false, true).result;
    expect(Array.from(culled.a.cellIndices)).toEqual([2]);
    expect(Array.from(culled.b.cellIndices)).toEqual([1]);
  });

  it('ignores cells outside every group (cellGroup = -1)', () => {
    const stride = 8;
    const coords = makeCoords(3, stride);
    const { geom, groups } = setup(coords, stride, { 0: [1] });
    const { result } = buildBinary(geom, groups, [stride, 1], null);

    expect(result[0].length).toBe(1);
    expect(Array.from(result[0].cellIndices)).toEqual([1]);
  });
});

// Closed ring (first vertex repeated) of an L shape: concave, so a fan from
// vertex 0 would cover the notch and the triangle areas would overshoot.
const L_RING = [0, 0, 4, 0, 4, 1, 1, 1, 1, 4, 0, 4, 0, 0];
const L_AREA = 7;

const triangleArea = (p: Float32Array, a: number, b: number, c: number) =>
  Math.abs(
    (p[2 * b] - p[2 * a]) * (p[2 * c + 1] - p[2 * a + 1]) -
      (p[2 * c] - p[2 * a]) * (p[2 * b + 1] - p[2 * a + 1]),
  ) / 2;

describe('buildBinary triangulation', () => {
  const stride = L_RING.length;
  const shifted = (dx: number) => L_RING.map((v, i) => (i % 2 === 0 ? v + dx : v));

  it('emits no indices unless asked', () => {
    const { geom, groups } = setup(new Float32Array(L_RING), stride, 'all');
    expect(buildBinary(geom, groups, [stride, 2], null).result[0].indices).toBeUndefined();
  });

  it('triangulates each cell into triangles that exactly cover it', () => {
    const coords = new Float32Array([...L_RING, ...shifted(10), ...shifted(20)]);
    const { geom, groups } = setup(coords, stride, { 0: [0, 2], 1: [1] });
    const { result, transferList } = buildBinary(geom, groups, [stride, 2], null, true);
    const vertsPerPoly = stride / 2;
    for (const key of ['0', '1']) {
      const { positions, indices, length } = result[key];
      expect(indices).toBeDefined();
      expect(transferList).toContain(indices!.buffer);
      expect(indices!.length % 3).toBe(0);
      let area = 0;
      for (let t = 0; t < indices!.length; t += 3) {
        const [a, b, c] = [indices![t], indices![t + 1], indices![t + 2]];
        // Every triangle stays inside one polygon's vertex range.
        const poly = Math.floor(a / vertsPerPoly);
        for (const v of [b, c]) expect(Math.floor(v / vertsPerPoly)).toBe(poly);
        expect(poly).toBeLessThan(length);
        area += triangleArea(positions, a, b, c);
      }
      expect(area).toBeCloseTo(L_AREA * length, 5);
    }
  });

  it('reuses cached triangles: a culled rebuild matches the full one', () => {
    const coords = new Float32Array([...L_RING, ...shifted(10), ...shifted(20)]);
    const { geom, groups } = setup(coords, stride, 'all');
    const full = buildBinary(geom, groups, [stride, 2], null, true).result[0];
    expect(geom.tris.size).toBe(1);
    // Only the middle cell (center x = 12) is in view.
    const culled = buildBinary(geom, groups, [stride, 2], [9, -1, 15, 5], true).result[0];
    expect(Array.from(culled.cellIndices)).toEqual([1]);
    const perCell = full.indices!.length / 3;
    const vertsPerPoly = stride / 2;
    const middle = Array.from(full.indices!.slice(perCell, 2 * perCell)).map(
      (i) => i - vertsPerPoly,
    );
    expect(Array.from(culled.indices!)).toEqual(middle);
  });

  it('counts the triangle cache in geomBytes', () => {
    const { geom, groups } = setup(new Float32Array(L_RING), stride, 'all');
    const before = geomBytes(geom);
    buildBinary(geom, groups, [stride, 2], null, true);
    expect(geomBytes(geom)).toBeGreaterThan(before);
  });
});

describe('deriveCenters', () => {
  it('computes bbox centers and the mean extent', () => {
    const stride = 8;
    const coords = new Float32Array([...squareAt(5, 5, 2), ...squareAt(20, -10, 4)]);
    const { centerX, centerY, cellSizeWorld } = deriveCenters(coords, stride, 2);

    expect(Array.from(centerX)).toEqual([5, 20]);
    expect(Array.from(centerY)).toEqual([5, -10]);
    // extents 4 and 8 → mean 6
    expect(cellSizeWorld).toBe(6);
  });

  it('skips non-finite vertices and marks all-NaN cells with a NaN center', () => {
    const stride = 8;
    const good = squareAt(5, 5, 2);
    const bad = [NaN, NaN, NaN, NaN, NaN, NaN, NaN, NaN];
    const coords = new Float32Array([...good, ...bad]);
    const { centerX, centerY, cellSizeWorld } = deriveCenters(coords, stride, 2);

    expect(centerX[0]).toBe(5);
    expect(Number.isNaN(centerX[1])).toBe(true);
    expect(Number.isNaN(centerY[1])).toBe(true);
    // the NaN cell is excluded from the mean, not propagated into it
    expect(cellSizeWorld).toBe(4);
  });
});

describe('buildGrid / queryGrid', () => {
  it('returns exactly the cells whose center lies inside the rect', () => {
    const n = 100;
    const centerX = new Float32Array(n);
    const centerY = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      centerX[i] = i % 10; // 10x10 lattice, coordinates 0..9
      centerY[i] = Math.floor(i / 10);
    }
    const grid = buildGrid(centerX, centerY, n);
    const hits = queryGrid(grid, centerX, centerY, [2, 3, 4.5, 5.5]);

    const expected: number[] = [];
    for (let i = 0; i < n; i++) {
      const x = centerX[i];
      const y = centerY[i];
      if (x >= 2 && x <= 4.5 && y >= 3 && y <= 5.5) expected.push(i);
    }
    expect(Array.from(hits).sort((a, b) => a - b)).toEqual(expected);
  });

  it('handles a rect entirely outside the data', () => {
    const centerX = new Float32Array([0, 1, 2]);
    const centerY = new Float32Array([0, 1, 2]);
    const grid = buildGrid(centerX, centerY, 3);
    expect(queryGrid(grid, centerX, centerY, [100, 100, 200, 200]).length).toBe(0);
  });
});

describe('evictGeometries', () => {
  const geom = (key: string, nPolys: number) => initGeometry(key, makeCoords(nPolys, 8), 8);
  const cacheOf = (...gs: GeomCache[]) => new Map(gs.map((g) => [g.uuid, g]));

  it('keeps everything that fits the budget', () => {
    const cache = cacheOf(geom('a', 10), geom('b', 10));
    const total = [...cache.values()].reduce((n, g) => n + geomBytes(g), 0);
    expect(evictGeometries(cache, 'b', total)).toEqual([]);
    expect([...cache.keys()]).toEqual(['a', 'b']);
  });

  it('drops least-recently-used entries first until it fits', () => {
    const a = geom('a', 100);
    const b = geom('b', 100);
    const c = geom('c', 100);
    const cache = cacheOf(a, b, c);
    const dropped = evictGeometries(cache, 'c', geomBytes(b) + geomBytes(c));
    expect(dropped).toEqual(['a']);
    expect([...cache.keys()]).toEqual(['b', 'c']);
  });

  it('never drops the kept geometry, even when it alone exceeds the budget', () => {
    const cache = cacheOf(geom('old', 100), geom('active', 100));
    const dropped = evictGeometries(cache, 'active', 1);
    expect(dropped).toEqual(['old']);
    expect([...cache.keys()]).toEqual(['active']);
  });

  it('skips over the kept geometry when it is the oldest', () => {
    const cache = cacheOf(geom('active', 100), geom('b', 100), geom('c', 100));
    const dropped = evictGeometries(cache, 'active', geomBytes(cache.get('active')!));
    expect(dropped).toEqual(['b', 'c']);
    expect([...cache.keys()]).toEqual(['active']);
  });
});

describe('pointInRing', () => {
  const square = [0, 0, 10, 0, 10, 10, 0, 10];

  it('separates inside from outside', () => {
    expect(pointInRing(5, 5, square)).toBe(true);
    expect(pointInRing(11, 5, square)).toBe(false);
    expect(pointInRing(5, -1, square)).toBe(false);
  });

  it('gives the same answer whether or not the ring repeats its first vertex', () => {
    const closed = [...square, 0, 0];
    expect(pointInRing(5, 5, closed)).toBe(true);
    expect(pointInRing(15, 5, closed)).toBe(false);
  });

  it('treats the notch of a concave lasso as outside', () => {
    // A "C" opening to the right: the notch spans x 4..10, y 4..6.
    const c = [0, 0, 10, 0, 10, 4, 4, 4, 4, 6, 10, 6, 10, 10, 0, 10];
    expect(pointInRing(2, 5, c)).toBe(true); // spine
    expect(pointInRing(7, 5, c)).toBe(false); // notch
    expect(pointInRing(7, 2, c)).toBe(true); // lower arm
  });
});

describe('selectCellsInRing', () => {
  // A 20 x 20 lattice of cells, 10 world units apart, cell id = row * 20 + col.
  const stride = 8;
  const lattice = () => {
    const coords = new Float32Array(400 * stride);
    for (let r = 0; r < 20; r++) {
      for (let c = 0; c < 20; c++) {
        coords.set(squareAt(c * 10, r * 10), (r * 20 + c) * stride);
      }
    }
    return initGeometry('lattice', coords, stride);
  };

  it('returns the cells whose center is inside, in ascending index order', () => {
    // Centers at x, y in {20, 30} -> cells 2*20+2, 2*20+3, 3*20+2, 3*20+3.
    const ring = [15, 15, 35, 15, 35, 35, 15, 35];
    expect(Array.from(selectCellsInRing(lattice(), ring))).toEqual([42, 43, 62, 63]);
  });

  it('is independent of the ring winding direction', () => {
    const cw = [15, 15, 35, 15, 35, 35, 15, 35];
    const ccw = [...cw].reverse().flatMap((_, i, a) => (i % 2 ? [] : [a[i + 1], a[i]]));
    const g = lattice();
    expect(Array.from(selectCellsInRing(g, ccw))).toEqual(Array.from(selectCellsInRing(g, cw)));
  });

  it('matches a brute-force scan of every center', () => {
    const g = lattice();
    // An irregular, concave lasso that straddles several grid bins.
    const ring = [-5, 40, 60, -5, 110, 50, 70, 70, 120, 150, 40, 195, 30, 100];
    const expected: number[] = [];
    for (let i = 0; i < g.nCells; i++) {
      if (pointInRing(g.centerX[i], g.centerY[i], ring)) expected.push(i);
    }
    expect(expected.length).toBeGreaterThan(0);
    expect(Array.from(selectCellsInRing(g, ring))).toEqual(expected);
  });

  it('selects nothing for a region with no cells, a degenerate ring, or non-finite input', () => {
    const g = lattice();
    expect(selectCellsInRing(g, [500, 500, 600, 500, 600, 600, 500, 600]).length).toBe(0);
    expect(selectCellsInRing(g, [0, 0, 10, 10]).length).toBe(0);
    expect(selectCellsInRing(g, [0, 0, 10, 0, Number.NaN, 10]).length).toBe(0);
  });

  it('skips a cell with no finite vertex instead of selecting it', () => {
    const coords = new Float32Array(2 * stride);
    coords.set(squareAt(5, 5), 0);
    coords.fill(Number.NaN, stride);
    const g = initGeometry('nan', coords, stride);
    expect(Array.from(selectCellsInRing(g, [0, 0, 10, 0, 10, 10, 0, 10]))).toEqual([0]);
  });

  it('skips outlines whose cell has no annotation value, so is not drawn', () => {
    const g = lattice();
    const ring = [15, 15, 35, 15, 35, 35, 15, 35];
    // Cell 43 is unlabeled; nothing past index 62 is in the obs table.
    const groups = buildCellGroup({ 0: [42, 62], 1: [44] }, g.nCells);
    expect(Array.from(selectCellsInRing(g, ring, groups))).toEqual([42, 62]);
    // 'all' (continuous, or a mismatched segmentation) draws every outline.
    expect(Array.from(selectCellsInRing(g, ring, buildCellGroup('all', g.nCells)))).toEqual([
      42, 43, 62, 63,
    ]);
  });

  it('returns a tight buffer, safe to transfer', () => {
    const hits = selectCellsInRing(lattice(), [15, 15, 35, 15, 35, 35, 15, 35]);
    expect(hits.buffer.byteLength).toBe(hits.byteLength);
  });
});

describe('selectCellsAlongPath', () => {
  // The same 20 x 20 lattice: centers at multiples of 10, cell id = row * 20 + col.
  const stride = 8;
  const lattice = () => {
    const coords = new Float32Array(400 * stride);
    for (let r = 0; r < 20; r++) {
      for (let c = 0; c < 20; c++) {
        coords.set(squareAt(c * 10, r * 10), (r * 20 + c) * stride);
      }
    }
    return initGeometry('lattice', coords, stride);
  };
  const sorted = (r: { indices: Uint32Array; distances: Float32Array }) =>
    Array.from(r.indices, (cell, k) => [cell, r.distances[k]] as const).sort((a, b) => a[0] - b[0]);

  it('takes the cells within half the width, with their distance along the path', () => {
    // Along row 5 (y = 50) from x = 15 to x = 45, half width 5: centers 20, 30, 40 on that row.
    const hits = sorted(selectCellsAlongPath(lattice(), [15, 50, 45, 50], 5));
    expect(hits).toEqual([
      [102, 5],
      [103, 15],
      [104, 25],
    ]);
  });

  it('cuts the ends square but rounds the bends', () => {
    const g = lattice();
    // Ends exactly on centers: a square end keeps the center it sits on, not the one past it.
    const straight = sorted(selectCellsAlongPath(g, [20, 50, 40, 50], 5)).map(([c]) => c);
    expect(straight).toEqual([102, 103, 104]);
    // An L bend at (40, 50): (50, 40) is outside both arms' rectangles but within the
    // rounded corner (distance ~14 > 10, so out at half width 10; in at 15).
    const bend = [20, 50, 40, 50, 40, 90];
    expect(sorted(selectCellsAlongPath(g, bend, 10)).map(([c]) => c)).not.toContain(85);
    expect(sorted(selectCellsAlongPath(g, bend, 15)).map(([c]) => c)).toContain(85);
  });

  it('counts a cell at a bend once, at its nearest segment', () => {
    const hits = selectCellsAlongPath(lattice(), [20, 50, 40, 50, 40, 90], 5);
    const cells = Array.from(hits.indices);
    expect(new Set(cells).size).toBe(cells.length);
    // The corner cell (40, 50) sits at the end of the first segment: 20 along.
    const corner = cells.indexOf(104);
    expect(hits.distances[corner]).toBe(20);
    // (40, 70) is on the second arm, 20 past the corner.
    expect(hits.distances[cells.indexOf(144)]).toBe(40);
  });

  it('matches a brute-force distance test on a straight diagonal', () => {
    const g = lattice();
    const [ax, ay, bx, by] = [5, 12, 170, 150];
    const half = 12;
    const l = Math.hypot(bx - ax, by - ay);
    const expected: number[] = [];
    for (let i = 0; i < g.nCells; i++) {
      const px = g.centerX[i] - ax;
      const py = g.centerY[i] - ay;
      const t = (px * (bx - ax) + py * (by - ay)) / l;
      const d = Math.abs(px * (by - ay) - py * (bx - ax)) / l;
      if (t >= 0 && t <= l && d <= half) expected.push(i);
    }
    expect(expected.length).toBeGreaterThan(10);
    const got = sorted(selectCellsAlongPath(g, [ax, ay, bx, by], half)).map(([c]) => c);
    expect(got).toEqual(expected);
  });

  it('skips undrawn cells and refuses a degenerate path', () => {
    const g = lattice();
    const groups = buildCellGroup({ 0: [102, 104] }, g.nCells);
    expect(sorted(selectCellsAlongPath(g, [15, 50, 45, 50], 5, groups)).map(([c]) => c)).toEqual([
      102, 104,
    ]);
    expect(selectCellsAlongPath(g, [15, 50], 5).indices.length).toBe(0);
    expect(selectCellsAlongPath(g, [15, 50, 45, 50], 0).indices.length).toBe(0);
    expect(selectCellsAlongPath(g, [15, 50, Number.NaN, 50], 5).indices.length).toBe(0);
  });
});
