// Pure polygon-geometry processing used by polygons.worker.ts.
// Kept free of worker globals so it can be unit-tested directly.
//
// The worker caches a dataset's geometry (keyed by uuid) and the caller then
// drives rebuilds with small parameter-only messages. That matters because
// rebuilds are triggered by pan/zoom, not just by annotation changes:
// re-posting polygonCoords would structured-clone ~50 MB per rebuild for a
// 240k-cell dataset (~200 MB at 1M cells).
//
// A uniform grid over per-cell polygon bbox centers lets a rebuild emit only
// the cells inside the current (padded) view rect, so medium/high resolution
// never uploads the whole tissue's vertices to the GPU. Centers are derived
// from the vertices already in hand rather than fetched from cells/obs
// (x_centroid/y_centroid) — same information, no extra server trip.
//
// Filled builds also carry triangle indices, triangulated here once per cell
// and resolution level and cached: deck.gl, handed `indices`, skips its own
// tessellation, which otherwise re-runs earcut over every cell on the main
// thread for each rebuild.

import { earcut } from '@math.gl/polygon';

export interface Grid {
  minX: number;
  minY: number;
  cellW: number;
  cellH: number;
  nx: number;
  ny: number;
  binStart: Uint32Array; // length nx*ny + 1
  order: Uint32Array; // cell indices sorted by bin
}

export interface GeomCache {
  uuid: string;
  polygonCoords: Float32Array;
  polygonOffset: number;
  nCells: number;
  centerX: Float32Array;
  centerY: Float32Array;
  cellSizeWorld: number; // mean polygon bbox extent, in world units
  grid: Grid;
  tris: Map<number, TriCache>; // keyed by vertex floats per polygon (the level)
}

// One level's triangulations, filled in as cells are first built at it.
export interface TriCache {
  stride: number; // room per cell: (vertices - 2) * 3 indices
  count: Uint16Array; // indices stored per cell; TRI_UNSET until triangulated
  data: Uint8Array | Uint16Array; // cell-local vertex indices, `stride` per cell
}

export const TRI_UNSET = 0xffff;

export interface GroupsCache {
  keys: string[];
  // cell index -> group ordinal into `keys`, or -1 for cells in no group.
  // null means "every cell belongs to the single group keys[0]".
  cellGroup: Int32Array | null;
}

export interface PolygonsGroupResult {
  positions: Float32Array;
  startIndices: Uint32Array;
  // Original cell index of each polygon in this buffer. Polygon index no longer
  // equals cell index once the view-window cull drops cells, so per-cell
  // coloring/tooltips must go through this mapping.
  cellIndices: Uint32Array;
  length: number;
  indices?: Uint32Array; // triangle vertex indices into positions, when triangulated
  points?: boolean; // positions holds one center (x, y) per cell, not a ring
}

// Per-cell polygon bbox centers + the mean bbox extent (used by the caller to
// map zoom level -> on-screen cell size -> resolution level).
//
// Non-finite vertices are skipped rather than propagated: a single NaN in the
// source array would otherwise make the mean extent NaN, and a NaN center makes
// a cell invisible to every view-rect query. A cell with no finite vertex at all
// gets a NaN center (so culling skips just that cell) and is left out of the mean.
export const deriveCenters = (coords: Float32Array, offset: number, nCells: number) => {
  const centerX = new Float32Array(nCells);
  const centerY = new Float32Array(nCells);
  let extentSum = 0;
  let finiteCells = 0;

  for (let i = 0; i < nCells; i++) {
    const start = i * offset;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let k = 0; k < offset; k += 2) {
      const x = coords[start + k];
      const y = coords[start + k + 1];
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    if (minX === Infinity) {
      centerX[i] = NaN;
      centerY[i] = NaN;
      continue;
    }
    centerX[i] = (minX + maxX) / 2;
    centerY[i] = (minY + maxY) / 2;
    extentSum += Math.max(maxX - minX, maxY - minY);
    finiteCells++;
  }

  return { centerX, centerY, cellSizeWorld: finiteCells > 0 ? extentSum / finiteCells : 0 };
};

// Uniform grid, counting-sorted so a view-rect query is a scan of the bins it
// overlaps. Bins are sized for ~64 cells each and kept roughly square.
export const buildGrid = (centerX: Float32Array, centerY: Float32Array, nCells: number): Grid => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < nCells; i++) {
    const x = centerX[i];
    const y = centerY[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue; // cell with no finite vertex
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 1;
    maxY = 1;
  }

  const w = maxX - minX || 1;
  const h = maxY - minY || 1;
  const targetBins = Math.max(1, Math.ceil(nCells / 64));
  const nx = Math.max(1, Math.round(Math.sqrt((targetBins * w) / h)));
  const ny = Math.max(1, Math.ceil(targetBins / nx));
  const cellW = w / nx;
  const cellH = h / ny;
  const nBins = nx * ny;

  const binOf = (i: number) => {
    let ix = Math.floor((centerX[i] - minX) / cellW);
    let iy = Math.floor((centerY[i] - minY) / cellH);
    if (ix < 0) ix = 0;
    else if (ix >= nx) ix = nx - 1;
    if (iy < 0) iy = 0;
    else if (iy >= ny) iy = ny - 1;
    return iy * nx + ix;
  };

  const binStart = new Uint32Array(nBins + 1);
  for (let i = 0; i < nCells; i++) binStart[binOf(i) + 1]++;
  for (let b = 0; b < nBins; b++) binStart[b + 1] += binStart[b];

  const cursor = binStart.slice(0, nBins);
  const order = new Uint32Array(nCells);
  for (let i = 0; i < nCells; i++) order[cursor[binOf(i)]++] = i;

  return { minX, minY, cellW, cellH, nx, ny, binStart, order };
};

// Cell indices whose bbox center falls inside [minX, minY, maxX, maxY].
export const queryGrid = (
  g: Grid,
  centerX: Float32Array,
  centerY: Float32Array,
  bounds: [number, number, number, number],
): Uint32Array => {
  const [minX, minY, maxX, maxY] = bounds;
  const clampX = (v: number) => (v < 0 ? 0 : v >= g.nx ? g.nx - 1 : v);
  const clampY = (v: number) => (v < 0 ? 0 : v >= g.ny ? g.ny - 1 : v);
  const ix0 = clampX(Math.floor((minX - g.minX) / g.cellW));
  const ix1 = clampX(Math.floor((maxX - g.minX) / g.cellW));
  const iy0 = clampY(Math.floor((minY - g.minY) / g.cellH));
  const iy1 = clampY(Math.floor((maxY - g.minY) / g.cellH));

  let capacity = 0;
  for (let iy = iy0; iy <= iy1; iy++) {
    const rowBase = iy * g.nx;
    capacity += g.binStart[rowBase + ix1 + 1] - g.binStart[rowBase + ix0];
  }

  const out = new Uint32Array(capacity);
  let m = 0;
  for (let iy = iy0; iy <= iy1; iy++) {
    const rowBase = iy * g.nx;
    const from = g.binStart[rowBase + ix0];
    const to = g.binStart[rowBase + ix1 + 1];
    for (let p = from; p < to; p++) {
      const i = g.order[p];
      const x = centerX[i];
      const y = centerY[i];
      if (x >= minX && x <= maxX && y >= minY && y <= maxY) out[m++] = i;
    }
  }
  // Bins are row-contiguous, so the scan above walks whole rows of the grid and
  // needs the exact per-cell test to drop the columns outside the rect.
  return out.subarray(0, m);
};

// Even-odd ray cast against a flat [x0, y0, x1, y1, ...] ring. The ring is
// treated as closed whether or not it repeats its first vertex.
export const pointInRing = (x: number, y: number, ring: ArrayLike<number>): boolean => {
  const n = ring.length / 2;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[2 * i];
    const yi = ring[2 * i + 1];
    const xj = ring[2 * j];
    const yj = ring[2 * j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

// Cells whose bbox center lies inside a lasso ring (world coordinates), in
// ascending cell-index order — which is obs-table order, so the result indexes
// straight into the table's barcodes. The grid narrows the test to the lasso's
// bounding box first, so a small lasso on a 1M-cell tissue touches a few bins.
// With `groups`, only cells that are drawn count: an outline whose cell has no
// value in the annotation (code 255, or past the end of the obs table) is in no
// group, so it is invisible and must not be selected.
export const selectCellsInRing = (
  cache: GeomCache,
  ring: ArrayLike<number>,
  groups?: GroupsCache,
): Uint32Array => {
  if (ring.length < 6) return new Uint32Array(0);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let k = 0; k < ring.length; k += 2) {
    const x = ring[k];
    const y = ring[k + 1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) return new Uint32Array(0);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const candidates = queryGrid(cache.grid, cache.centerX, cache.centerY, [minX, minY, maxX, maxY]);
  const cellGroup = groups?.cellGroup;
  const hits = new Uint32Array(candidates.length);
  let m = 0;
  for (let t = 0; t < candidates.length; t++) {
    const cell = candidates[t];
    if (cellGroup && cellGroup[cell] < 0) continue;
    if (pointInRing(cache.centerX[cell], cache.centerY[cell], ring)) hits[m++] = cell;
  }
  return hits.slice(0, m).sort();
};

// Cells whose bbox center lies within `halfWidth` of a path (flat world-space
// [x, y, ...], two or more points), for an expression gradient. Each cell goes to its
// nearest segment, so a bend never counts a cell twice; the bends are rounded so
// the outside of a corner keeps its cells, while the path's two ends are cut
// square. `distances` is each hit's position along the path (world units).
// Only drawn cells count, as for selectCellsInRing.
export const selectCellsAlongPath = (
  cache: GeomCache,
  path: ArrayLike<number>,
  halfWidth: number,
  groups?: GroupsCache,
): { indices: Uint32Array; distances: Float32Array } => {
  const empty = { indices: new Uint32Array(0), distances: new Float32Array(0) };
  const nSeg = path.length / 2 - 1;
  if (nSeg < 1 || !(halfWidth > 0)) return empty;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let k = 0; k < path.length; k += 2) {
    const x = path[k];
    const y = path[k + 1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) return empty;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  // Unit direction, length and start offset of each segment.
  const dx = new Float64Array(nSeg);
  const dy = new Float64Array(nSeg);
  const len = new Float64Array(nSeg);
  const start = new Float64Array(nSeg);
  let total = 0;
  for (let k = 0; k < nSeg; k++) {
    const ex = path[2 * k + 2] - path[2 * k];
    const ey = path[2 * k + 3] - path[2 * k + 1];
    const l = Math.hypot(ex, ey);
    len[k] = l;
    dx[k] = l > 0 ? ex / l : 0;
    dy[k] = l > 0 ? ey / l : 0;
    start[k] = total;
    total += l;
  }

  const candidates = queryGrid(cache.grid, cache.centerX, cache.centerY, [
    minX - halfWidth,
    minY - halfWidth,
    maxX + halfWidth,
    maxY + halfWidth,
  ]);
  const cellGroup = groups?.cellGroup;
  const limit = halfWidth * halfWidth;
  const indices = new Uint32Array(candidates.length);
  const distances = new Float32Array(candidates.length);
  let m = 0;
  for (let c = 0; c < candidates.length; c++) {
    const cell = candidates[c];
    if (cellGroup && cellGroup[cell] < 0) continue;
    const x = cache.centerX[cell];
    const y = cache.centerY[cell];
    let best = Infinity;
    let bestS = 0;
    for (let k = 0; k < nSeg; k++) {
      const px = x - path[2 * k];
      const py = y - path[2 * k + 1];
      let t = px * dx[k] + py * dy[k];
      // Square ends: nothing before the first point or past the last.
      if ((k === 0 && t < 0) || (k === nSeg - 1 && t > len[k])) continue;
      if (t < 0) t = 0;
      else if (t > len[k]) t = len[k];
      const ox = px - t * dx[k];
      const oy = py - t * dy[k];
      const d = ox * ox + oy * oy;
      if (d < best) {
        best = d;
        bestS = start[k] + t;
      }
    }
    if (best <= limit) {
      indices[m] = cell;
      distances[m++] = bestS;
    }
  }
  return { indices: indices.slice(0, m), distances: distances.slice(0, m) };
};

// The full per-dataset geometry cache: cell count, bbox centers, mean extent,
// and the culling grid, all derived from the flat vertex array.
export const initGeometry = (
  uuid: string,
  polygonCoords: Float32Array,
  polygonOffset: number,
): GeomCache => {
  const nCells = polygonOffset > 0 ? Math.round(polygonCoords.length / polygonOffset) : 0;
  const { centerX, centerY, cellSizeWorld } = deriveCenters(polygonCoords, polygonOffset, nCells);
  return {
    uuid,
    polygonCoords,
    polygonOffset,
    nCells,
    centerX,
    centerY,
    cellSizeWorld,
    grid: buildGrid(centerX, centerY, nCells),
    tris: new Map(),
  };
};

// Resident size of a cached geometry: the vertex array dominates, the rest is
// per-cell centers and the grid's index arrays.
export const geomBytes = (g: GeomCache): number =>
  g.polygonCoords.byteLength +
  g.centerX.byteLength +
  g.centerY.byteLength +
  g.grid.binStart.byteLength +
  g.grid.order.byteLength +
  [...g.tris.values()].reduce((n, t) => n + t.count.byteLength + t.data.byteLength, 0);

const triCacheFor = (cache: GeomCache, nVerts: number): TriCache => {
  let t = cache.tris.get(nVerts);
  if (!t) {
    const verts = nVerts / 2;
    const stride = Math.max(0, (verts - 2) * 3);
    const size = cache.nCells * stride;
    t = {
      stride,
      count: new Uint16Array(cache.nCells).fill(TRI_UNSET),
      data: verts <= 256 ? new Uint8Array(size) : new Uint16Array(size),
    };
    cache.tris.set(nVerts, t);
  }
  return t;
};

// Triangulates `cell` at this level unless it already is. `scratch` holds
// nVerts floats; the polygon is written exactly as buildBinary writes it, so
// the indices match the positions deck.gl draws.
const ensureTris = (
  cache: GeomCache,
  t: TriCache,
  cell: number,
  nVerts: number,
  step: number,
  scratch: Float32Array,
) => {
  if (t.count[cell] !== TRI_UNSET) return;
  writePolygon(
    cache.polygonCoords,
    cell * cache.polygonOffset,
    cache.polygonOffset,
    scratch,
    0,
    nVerts,
    step,
  );
  const tri = earcut(scratch, undefined, 2);
  // A simple ring of n vertices has n - 2 triangles; a self-intersecting one
  // can't exceed that either, but never write past the cell's slot.
  const n = Math.min(tri.length - (tri.length % 3), t.stride);
  const base = cell * t.stride;
  for (let i = 0; i < n; i++) t.data[base + i] = tri[i];
  t.count[cell] = n;
};

// Drops least-recently-used geometries (Map insertion order, oldest first) until
// the cache fits `budgetBytes`. `keep` (the active geometry) is never dropped, so
// a single geometry larger than the budget still stays usable. Returns the keys
// dropped.
export const evictGeometries = (
  cache: Map<string, GeomCache>,
  keep: string,
  budgetBytes: number,
): string[] => {
  let total = 0;
  for (const g of cache.values()) total += geomBytes(g);
  const dropped: string[] = [];
  for (const [key, g] of cache) {
    if (total <= budgetBytes) break;
    if (key === keep) continue;
    cache.delete(key);
    total -= geomBytes(g);
    dropped.push(key);
  }
  return dropped;
};

// The cell→group mapping for one slot. 'all' is the sentinel for "every cell in
// one group" (continuous annotations / the base geometry) — sending 1M explicit
// indices for that would be pure waste.
export const buildCellGroup = (
  groups: Record<string, number[]> | 'all',
  nCells: number,
): GroupsCache => {
  if (groups === 'all') return { keys: ['0'], cellGroup: null };
  const keys = Object.keys(groups);
  const cellGroup = new Int32Array(nCells).fill(-1);
  keys.forEach((key, ord) => {
    const indices = groups[key];
    for (let i = 0; i < indices.length; i++) {
      const cell = indices[i];
      if (cell >= 0 && cell < nCells) cellGroup[cell] = ord;
    }
  });
  return { keys, cellGroup };
};

// Copy one polygon's vertices into the destination buffer, downsampling to
// nVerts floats. Unchanged from the original single-resolution implementation.
export const writePolygon = (
  coords: Float32Array,
  srcStart: number,
  polygonOffset: number,
  positions: Float32Array,
  dstStart: number,
  nVerts: number,
  step: number,
) => {
  if (nVerts === polygonOffset) {
    // "High": target size equals source size, so copy verbatim (faster, exact).
    positions.set(coords.subarray(srcStart, srcStart + polygonOffset), dstStart);
    // Stored rings already repeat vertex 0 at the end, but the renderer needs
    // that guaranteed, not assumed — an unclosed ring draws an open gap. Writing
    // it unconditionally is a no-op on well-formed input and costs one store.
    positions[dstStart + nVerts - 2] = positions[dstStart];
    positions[dstStart + nVerts - 1] = positions[dstStart + 1];
    return;
  }

  // first point
  positions[dstStart] = coords[srcStart];
  positions[dstStart + 1] = coords[srcStart + 1];

  // middle points, without reading past the source polygon or writing past dst
  let j = 2;
  for (let k = step; j < nVerts - 2 && k < polygonOffset - 2; k += step, j += 2) {
    positions[dstStart + j] = coords[srcStart + k];
    positions[dstStart + j + 1] = coords[srcStart + k + 1];
  }

  // close the polygon (last point matches the first)
  positions[dstStart + nVerts - 2] = positions[dstStart];
  positions[dstStart + nVerts - 1] = positions[dstStart + 1];
};

export const buildBinary = (
  cache: GeomCache,
  groups: GroupsCache,
  resolutionLevel: [number, number],
  viewBounds: [number, number, number, number] | null,
  triangulate = false,
  points = false,
): {
  result: Record<string, PolygonsGroupResult>;
  transferList: ArrayBuffer[];
} => {
  if (points) return buildPoints(cache, groups, viewBounds);
  const nVerts = resolutionLevel[0];
  const step = resolutionLevel[1];
  const vertexCountPerPoly = nVerts / 2;

  const candidates = viewBounds
    ? queryGrid(cache.grid, cache.centerX, cache.centerY, viewBounds)
    : null;
  const nCandidates = candidates ? candidates.length : cache.nCells;

  const { keys, cellGroup } = groups;
  const nGroups = keys.length;

  // Two passes so each group's buffers are allocated exactly once.
  const counts = new Uint32Array(nGroups);
  const indexCounts = new Uint32Array(nGroups);
  const tris = triangulate ? triCacheFor(cache, nVerts) : null;
  const scratch = tris ? new Float32Array(nVerts) : null;
  for (let t = 0; t < nCandidates; t++) {
    const cell = candidates ? candidates[t] : t;
    const ord = cellGroup ? cellGroup[cell] : 0;
    if (ord < 0) continue;
    counts[ord]++;
    if (tris) {
      ensureTris(cache, tris, cell, nVerts, step, scratch as Float32Array);
      indexCounts[ord] += tris.count[cell];
    }
  }

  const result: Record<string, PolygonsGroupResult> = {};
  const transferList: ArrayBuffer[] = [];
  const filled = new Uint32Array(nGroups);

  for (let ord = 0; ord < nGroups; ord++) {
    const n = counts[ord];
    if (n === 0) continue;
    const startIndices = new Uint32Array(n + 1);
    for (let i = 0; i <= n; i++) startIndices[i] = i * vertexCountPerPoly;
    result[keys[ord]] = {
      positions: new Float32Array(n * nVerts),
      startIndices,
      cellIndices: new Uint32Array(n),
      length: n,
      ...(tris ? { indices: new Uint32Array(indexCounts[ord]) } : {}),
    };
  }
  const indexFilled = new Uint32Array(nGroups);

  for (let t = 0; t < nCandidates; t++) {
    const cell = candidates ? candidates[t] : t;
    const ord = cellGroup ? cellGroup[cell] : 0;
    if (ord < 0) continue;
    const bucket = result[keys[ord]];
    if (!bucket) continue;
    const slotIndex = filled[ord]++;
    bucket.cellIndices[slotIndex] = cell;
    writePolygon(
      cache.polygonCoords,
      cell * cache.polygonOffset,
      cache.polygonOffset,
      bucket.positions,
      slotIndex * nVerts,
      nVerts,
      step,
    );
    if (tris) {
      const out = bucket.indices as Uint32Array;
      const vertexStart = slotIndex * vertexCountPerPoly;
      const base = cell * tris.stride;
      const m = tris.count[cell];
      let o = indexFilled[ord];
      for (let i = 0; i < m; i++) out[o++] = tris.data[base + i] + vertexStart;
      indexFilled[ord] = o;
    }
  }

  for (const key in result) {
    // Transferred, not cloned: these buffers were built here and are handed off.
    transferList.push(result[key].positions.buffer as ArrayBuffer);
    transferList.push(result[key].startIndices.buffer as ArrayBuffer);
    transferList.push(result[key].cellIndices.buffer as ArrayBuffer);
    const { indices } = result[key];
    if (indices) transferList.push(indices.buffer as ArrayBuffer);
  }

  return { result, transferList };
};

// "View as points": each cell is its polygon's bbox center, already held for the
// view grid, so a build is two floats per cell with no vertex reads. The buffer
// shape matches buildBinary's (startIndices included) so callers keep one type.
export const buildPoints = (
  cache: GeomCache,
  groups: GroupsCache,
  viewBounds: [number, number, number, number] | null,
): {
  result: Record<string, PolygonsGroupResult>;
  transferList: ArrayBuffer[];
} => {
  const candidates = viewBounds
    ? queryGrid(cache.grid, cache.centerX, cache.centerY, viewBounds)
    : null;
  const nCandidates = candidates ? candidates.length : cache.nCells;
  const { keys, cellGroup } = groups;
  const nGroups = keys.length;

  const counts = new Uint32Array(nGroups);
  for (let t = 0; t < nCandidates; t++) {
    const ord = cellGroup ? cellGroup[candidates ? candidates[t] : t] : 0;
    if (ord >= 0) counts[ord]++;
  }

  const result: Record<string, PolygonsGroupResult> = {};
  for (let ord = 0; ord < nGroups; ord++) {
    const n = counts[ord];
    if (n === 0) continue;
    const startIndices = new Uint32Array(n + 1);
    for (let i = 0; i <= n; i++) startIndices[i] = i;
    result[keys[ord]] = {
      positions: new Float32Array(n * 2),
      startIndices,
      cellIndices: new Uint32Array(n),
      length: n,
      points: true,
    };
  }

  const filled = new Uint32Array(nGroups);
  for (let t = 0; t < nCandidates; t++) {
    const cell = candidates ? candidates[t] : t;
    const ord = cellGroup ? cellGroup[cell] : 0;
    if (ord < 0) continue;
    const bucket = result[keys[ord]];
    const i = filled[ord]++;
    bucket.cellIndices[i] = cell;
    bucket.positions[i * 2] = cache.centerX[cell];
    bucket.positions[i * 2 + 1] = cache.centerY[cell];
  }

  const transferList: ArrayBuffer[] = [];
  for (const key in result) {
    transferList.push(result[key].positions.buffer as ArrayBuffer);
    transferList.push(result[key].startIndices.buffer as ArrayBuffer);
    transferList.push(result[key].cellIndices.buffer as ArrayBuffer);
  }
  return { result, transferList };
};
