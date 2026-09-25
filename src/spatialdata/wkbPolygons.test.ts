import { describe, it, expect } from 'vitest';
import {
  MAX_RING_VERTICES,
  closedRingLength,
  flattenWkbPolygons,
  joinIndex,
  outerRing,
} from './wkbPolygons';
import { IDENTITY } from './transforms';

type Ring = [number, number][];

// WKB Polygon (type 3), or with `dims` 3 an ISO Polygon Z (1003).
const wkbPolygon = (rings: Ring[], { little = true, dims = 2 } = {}): Uint8Array => {
  const size = 9 + rings.reduce((n, r) => n + 4 + r.length * dims * 8, 0);
  const view = new DataView(new ArrayBuffer(size));
  let o = 0;
  view.setUint8(o, little ? 1 : 0);
  view.setUint32(o + 1, dims === 3 ? 1003 : 3, little);
  view.setUint32(o + 5, rings.length, little);
  o += 9;
  for (const ring of rings) {
    view.setUint32(o, ring.length, little);
    o += 4;
    for (const [x, y] of ring) {
      view.setFloat64(o, x, little);
      view.setFloat64(o + 8, y, little);
      if (dims === 3) view.setFloat64(o + 16, 99, little);
      o += dims * 8;
    }
  }
  return new Uint8Array(view.buffer);
};

const wkbMultiPolygon = (polys: Uint8Array[]): Uint8Array => {
  const size = 9 + polys.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setUint8(0, 1);
  view.setUint32(1, 6, true);
  view.setUint32(5, polys.length, true);
  let o = 9;
  for (const p of polys) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

const square: Ring = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
  [0, 0],
];

const vertices = (coords: Float32Array, cell: number, offset: number) =>
  Array.from({ length: offset / 2 }, (_, i) => [
    coords[cell * offset + i * 2],
    coords[cell * offset + i * 2 + 1],
  ]);

describe('outerRing', () => {
  it('reads little- and big-endian polygons', () => {
    for (const little of [true, false]) {
      const ring = outerRing(wkbPolygon([square], { little }));
      expect(ring?.n).toBe(5);
      expect(closedRingLength(ring!)).toBe(5);
    }
  });

  it('takes the first ring (the exterior), ignoring holes', () => {
    const hole: Ring = [
      [0.2, 0.2],
      [0.4, 0.2],
      [0.3, 0.4],
      [0.2, 0.2],
    ];
    expect(outerRing(wkbPolygon([square, hole]))?.n).toBe(5);
  });

  it("uses a MultiPolygon's first polygon", () => {
    const tri: Ring = [
      [5, 5],
      [6, 5],
      [5, 6],
      [5, 5],
    ];
    const ring = outerRing(wkbMultiPolygon([wkbPolygon([tri]), wkbPolygon([square])]));
    expect(ring?.n).toBe(4);
  });

  it('returns null for missing, empty, or truncated geometry', () => {
    expect(outerRing(null)).toBeNull();
    expect(outerRing(wkbPolygon([]))).toBeNull();
    expect(outerRing(wkbPolygon([square]).subarray(0, 30))).toBeNull();
  });
});

describe('flattenWkbPolygons', () => {
  it('pads short rings with the closing vertex up to the longest ring', () => {
    const tri: Ring = [
      [0, 0],
      [2, 0],
      [0, 2],
      [0, 0],
    ];
    const { coords, polygonOffset, nMissing } = flattenWkbPolygons(
      [wkbPolygon([square]), wkbPolygon([tri])],
      IDENTITY,
    );
    expect(polygonOffset).toBe(10); // 5 vertices
    expect(nMissing).toBe(0);
    expect(vertices(coords, 0, polygonOffset)).toEqual(square);
    expect(vertices(coords, 1, polygonOffset)).toEqual([...tri, [0, 0]]);
  });

  it('closes an unclosed ring', () => {
    const open: Ring = square.slice(0, 4);
    const { coords, polygonOffset } = flattenWkbPolygons([wkbPolygon([open])], IDENTITY);
    expect(polygonOffset).toBe(10);
    expect(vertices(coords, 0, polygonOffset)).toEqual(square);
  });

  it('applies the transform to every vertex, and ignores Z', () => {
    const { coords } = flattenWkbPolygons([wkbPolygon([square], { dims: 3 })], {
      ...IDENTITY,
      a: 2,
      d: 3,
      tx: 10,
    });
    expect(vertices(coords, 0, 10)).toEqual([
      [10, 0],
      [12, 0],
      [12, 3],
      [10, 3],
      [10, 0],
    ]);
  });

  it('resamples rings longer than the cap, keeping them closed', () => {
    const n = MAX_RING_VERTICES * 2;
    const circle: Ring = Array.from({ length: n }, (_, i) => [
      Math.cos((2 * Math.PI * i) / n),
      Math.sin((2 * Math.PI * i) / n),
    ]);
    circle.push(circle[0]);
    const { coords, polygonOffset } = flattenWkbPolygons([wkbPolygon([circle])], IDENTITY);
    expect(polygonOffset).toBe(MAX_RING_VERTICES * 2);
    const v = vertices(coords, 0, polygonOffset);
    expect(v[0]).toEqual(v[v.length - 1]);
    expect(v[0][0]).toBeCloseTo(1);
  });

  it('writes rows into their table slots and leaves unmatched slots NaN', () => {
    const shifted: Ring = square.map(([x, y]) => [x + 5, y]);
    const { coords, polygonOffset, nMissing } = flattenWkbPolygons(
      [wkbPolygon([square]), wkbPolygon([shifted]), wkbPolygon([square])],
      IDENTITY,
      Int32Array.from([2, 0, -1]), // row 2 has no table row
      3,
    );
    expect(vertices(coords, 0, polygonOffset)[0]).toEqual([5, 0]);
    expect(vertices(coords, 2, polygonOffset)[0]).toEqual([0, 0]);
    expect(vertices(coords, 1, polygonOffset).flat().every(Number.isNaN)).toBe(true);
    expect(nMissing).toBe(1);
  });
});

describe('joinIndex', () => {
  it('skips the lookup when both sides are already in the same order', () => {
    expect(joinIndex(['a', 'b'], ['a', 'b'])).toEqual({ destIndex: null, nUnmatched: 0 });
  });

  it('maps each shape to its table row by id', () => {
    const { destIndex, nUnmatched } = joinIndex(['c', 'a', 'x'], ['a', 'b', 'c']);
    expect(Array.from(destIndex!)).toEqual([2, 0, -1]);
    expect(nUnmatched).toBe(1);
  });
});
