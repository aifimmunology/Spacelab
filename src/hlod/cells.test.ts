import { describe, expect, it } from 'vitest';
import { cellBox, cellsInBox, coalesce, intersects } from './cells';
import { xy2d } from './hilbert';
import { mulberry32 } from './testing';
import type { Box, Extent } from './types';

const ext: Extent = { x0: 10, y0: -5, size: 100 };

const brute = (box: Box, depth: number): number[] => {
  const n = 2 ** depth;
  const s = ext.size / n;
  if (
    box[2] < ext.x0 ||
    box[3] < ext.y0 ||
    box[0] > ext.x0 + ext.size ||
    box[1] > ext.y0 + ext.size
  )
    return [];
  const out = new Set<number>();
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const cx = ext.x0 + i * s;
      const cy = ext.y0 + j * s;
      const hx = (box[0] < cx + s && box[2] >= cx) || (i === n - 1 && box[0] >= cx);
      const hy = (box[1] < cy + s && box[3] >= cy) || (j === n - 1 && box[1] >= cy);
      if (hx && hy) out.add(xy2d(depth, i, j));
    }
  }
  return [...out].sort((a, b) => a - b);
};

describe('cellsInBox', () => {
  it('equals brute-force enumeration, sorted and unique', () => {
    const rand = mulberry32(5);
    for (let k = 0; k < 300; k++) {
      const depth = Math.floor(rand() * 6);
      const x = -20 + rand() * 140;
      const y = -25 + rand() * 140;
      const box: Box = [x, y, x + rand() * 60, y + rand() * 60];
      const got = cellsInBox(box, depth, ext);
      expect(got).toEqual(brute(box, depth));
      expect(new Set(got).size).toBe(got.length);
    }
  });

  it('clamps partial overlaps and drops boxes wholly outside', () => {
    expect(cellsInBox([-1000, -1000, 10.5, -4.5], 2, ext)).toEqual([0]);
    expect(cellsInBox([500, 500, 600, 600], 3, ext)).toEqual([]);
    expect(cellsInBox([-1e9, -1e9, 1e9, 1e9], 2, ext)).toHaveLength(16);
  });

  it('cellBox is the box of the cell a point maps to', () => {
    const b = cellBox(xy2d(3, 5, 2), 3, ext);
    expect(b).toEqual([10 + 5 * 12.5, -5 + 2 * 12.5, 10 + 6 * 12.5, -5 + 3 * 12.5]);
    expect(intersects(b, [b[2], b[3], b[2] + 1, b[3] + 1])).toBe(true);
    expect(intersects(b, [b[2] + 0.1, b[3], b[2] + 1, b[3] + 1])).toBe(false);
  });
});

describe('coalesce', () => {
  it('merges exactly the ranges within maxGapRows and keeps cell membership', () => {
    const rs = [
      { start: 100, end: 120, cells: [5] },
      { start: 0, end: 10, cells: [1] },
      { start: 15, end: 20, cells: [2] },
      { start: 121, end: 130, cells: [6] },
    ];
    expect(coalesce(rs, 5)).toEqual([
      { start: 0, end: 20, cells: [1, 2] },
      { start: 100, end: 130, cells: [5, 6] },
    ]);
    expect(coalesce(rs, 4)).toHaveLength(3);
    expect(coalesce(rs, 0)).toHaveLength(4);
    expect(rs[1].cells).toEqual([1]); // inputs untouched
  });
});
