// WKB cell boundaries -> the app's fixed-stride polygon layout. The polygon
// worker (polygonsProcessing.ts) reads `polygonOffset` floats per cell, closed
// rings, in world (image pixel) space. GeoParquet rings are ragged (11–25
// vertices for Xenium), so each ring is padded to the longest by repeating its
// closing vertex, which draws nothing extra.
//
// Decoding straight into the Float32Array (instead of hyparquet's default
// WKB -> GeoJSON) skips ~5M throwaway coordinate arrays at 200k cells.

import type { Affine2D } from './transforms';

const WKB_POLYGON = 3;
const WKB_MULTIPOLYGON = 6;

// A ring longer than this is resampled down to it. Xenium never gets close
// (max 25); the cap bounds memory if another platform writes dense outlines,
// since every cell pays for the longest one.
export const MAX_RING_VERTICES = 64;

interface RingRef {
  view: DataView;
  little: boolean;
  start: number; // byte offset of the first coordinate
  n: number; // points in the ring as stored
  stride: number; // bytes per point (16 for XY, 24 for XYZ/XYM, 32 for XYZM)
}

// ISO (1003, 2003, 3003) and EWKB (high-bit flags) dimension variants.
const geometryInfo = (raw: number): { type: number; dims: number; hasSrid: boolean } => {
  const hasSrid = (raw & 0x20000000) !== 0;
  const ewkbZ = (raw & 0x80000000) !== 0;
  const ewkbM = (raw & 0x40000000) !== 0;
  const base = raw & 0x0fffffff;
  const iso = Math.floor(base / 1000);
  const type = base % 1000;
  let dims = 2;
  if (ewkbZ || iso === 1 || iso === 3) dims++;
  if (ewkbM || iso === 2 || iso === 3) dims++;
  return { type, dims, hasSrid };
};

// The outer ring of a Polygon, or of a MultiPolygon's first polygon — a cell
// is one outline, and the app draws one ring per cell. null for empty or
// unsupported geometry.
export const outerRing = (bytes: Uint8Array | null | undefined): RingRef | null => {
  if (!bytes || bytes.byteLength < 9) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  const readHeader = () => {
    const little = view.getUint8(pos) === 1;
    const info = geometryInfo(view.getUint32(pos + 1, little));
    pos += 5 + (info.hasSrid ? 4 : 0);
    return { little, ...info };
  };

  let head = readHeader();
  if (head.type === WKB_MULTIPOLYGON) {
    if (view.getUint32(pos, head.little) === 0) return null;
    pos += 4;
    head = readHeader();
  }
  if (head.type !== WKB_POLYGON) return null;
  if (view.getUint32(pos, head.little) === 0) return null; // no rings
  pos += 4;
  const n = view.getUint32(pos, head.little);
  pos += 4;
  if (n === 0) return null;
  const stride = head.dims * 8;
  if (pos + n * stride > bytes.byteLength) return null; // truncated
  return { view, little: head.little, start: pos, n, stride };
};

const xAt = (ring: RingRef, i: number) =>
  ring.view.getFloat64(ring.start + i * ring.stride, ring.little);
const yAt = (ring: RingRef, i: number) =>
  ring.view.getFloat64(ring.start + i * ring.stride + 8, ring.little);

const isClosed = (ring: RingRef): boolean =>
  xAt(ring, 0) === xAt(ring, ring.n - 1) && yAt(ring, 0) === yAt(ring, ring.n - 1);

// Vertices this ring occupies once closed (an unclosed ring gains one).
export const closedRingLength = (ring: RingRef): number => ring.n + (isClosed(ring) ? 0 : 1);

// Writes one closed, transformed ring of exactly `nVerts` vertices at `dst[at]`:
// resampled when longer, padded with the closing vertex when shorter.
export const writeRing = (
  ring: RingRef,
  dst: Float32Array,
  at: number,
  nVerts: number,
  t: Affine2D,
) => {
  const len = closedRingLength(ring);
  // Index len-1 of an unclosed ring is the appended closing vertex, i.e. vertex 0.
  const src = (i: number) => (i < ring.n ? i : 0);
  const put = (slot: number, i: number) => {
    const x = xAt(ring, i);
    const y = yAt(ring, i);
    dst[at + slot * 2] = t.a * x + t.b * y + t.tx;
    dst[at + slot * 2 + 1] = t.c * x + t.d * y + t.ty;
  };

  if (len <= nVerts) {
    for (let i = 0; i < len; i++) put(i, src(i));
    for (let i = len; i < nVerts; i++) put(i, src(len - 1));
    return;
  }
  // Evenly spaced source vertices, keeping the first and the closing one.
  for (let i = 0; i < nVerts; i++) put(i, src(Math.round((i * (len - 1)) / (nVerts - 1))));
};

export interface FlatPolygons {
  coords: Float32Array;
  polygonOffset: number; // floats per cell
  nMissing: number; // destination cells left without geometry (NaN-filled)
}

// Flattens WKB geometries into the fixed-stride layout. `destIndex[i]` is the
// output cell slot for source row i (-1 to drop it); null keeps source order.
// Slots nobody writes stay NaN, which the polygon worker treats as "no
// geometry" (NaN center, skipped by the view cull) rather than a cell at 0,0.
export const flattenWkbPolygons = (
  wkbs: ArrayLike<Uint8Array | null | undefined>,
  t: Affine2D,
  destIndex: Int32Array | null = null,
  nDest = wkbs.length,
): FlatPolygons => {
  // Two passes, re-parsing the (cheap) header in the second, rather than
  // holding a ring object per cell — 1M of them is 100+ MB of garbage.
  let longest = 0;
  for (let i = 0; i < wkbs.length; i++) {
    const ring = outerRing(wkbs[i]);
    if (ring) longest = Math.max(longest, closedRingLength(ring));
  }
  const nVerts = Math.min(Math.max(longest, 4), MAX_RING_VERTICES);
  const polygonOffset = nVerts * 2;

  const coords = new Float32Array(nDest * polygonOffset).fill(NaN);
  const written = new Uint8Array(nDest);
  for (let i = 0; i < wkbs.length; i++) {
    const slot = destIndex ? destIndex[i] : i;
    if (slot < 0 || slot >= nDest) continue;
    const ring = outerRing(wkbs[i]);
    if (!ring) continue;
    writeRing(ring, coords, slot * polygonOffset, nVerts, t);
    written[slot] = 1;
  }
  let nMissing = 0;
  for (let i = 0; i < nDest; i++) if (!written[i]) nMissing++;
  return { coords, polygonOffset, nMissing };
};

// Source row -> table row, by matching each shape's id against the table's
// join column. Shapes absent from the table map to -1 (dropped).
export const joinIndex = (
  shapeIds: ArrayLike<unknown>,
  tableIds: ArrayLike<unknown>,
): { destIndex: Int32Array | null; nUnmatched: number } => {
  const n = shapeIds.length;
  // Fast path: spatialdata_io writes shapes and table in the same order, and
  // checking that is far cheaper than building the lookup.
  if (n === tableIds.length) {
    let same = true;
    for (let i = 0; i < n; i++) {
      if (String(shapeIds[i]) !== String(tableIds[i])) {
        same = false;
        break;
      }
    }
    if (same) return { destIndex: null, nUnmatched: 0 };
  }
  const rowOf = new Map<string, number>();
  for (let r = 0; r < tableIds.length; r++) rowOf.set(String(tableIds[r]), r);
  const destIndex = new Int32Array(n);
  let nUnmatched = 0;
  for (let i = 0; i < n; i++) {
    const r = rowOf.get(String(shapeIds[i]));
    destIndex[i] = r ?? -1;
    if (r === undefined) nUnmatched++;
  }
  return { destIndex, nUnmatched };
};
