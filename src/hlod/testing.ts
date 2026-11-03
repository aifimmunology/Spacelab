// Test helpers: an in-memory gene laid out exactly as the Python build lays it
// out (level-major, Hilbert-sorted within a level), and a recording fake store.

import { blockOffsets } from './cells';
import { xy2d } from './hilbert';
import type { CoordsSource } from './scheduler';
import type { Extent, GeneIndex } from './types';

export const mulberry32 = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

export interface FakeGene {
  index: GeneIndex;
  coords: Float32Array;
  extent: Extent;
}

// n points, 30% in a hotspot; levels by the build's F[d] = min(1, P·4^d / n).
export const fakeGene = (n: number, P: number, opts: { g?: number; seed?: number } = {}) => {
  const g = opts.g ?? 1;
  const rand = mulberry32(opts.seed ?? 1);
  const extent: Extent = { x0: 0, y0: 0, size: 1000 };
  let Dmax = 0;
  while (Dmax < 6 && P * 4 ** Dmax < n) Dmax++;
  Dmax = Math.max(1, Dmax);
  const K = 16;
  const pts = [];
  for (let i = 0; i < n; i++) {
    const hot = rand() < 0.3;
    const x = hot ? 300 + rand() * 40 : rand() * 1000;
    const y = hot ? 600 + rand() * 40 : rand() * 1000;
    const r = rand();
    let level = 0;
    while (level < Dmax && r >= Math.min(1, (P * 4 ** level) / n)) level++;
    const q = (v: number) => Math.min(Math.floor((v / extent.size) * 2 ** K), 2 ** K - 1);
    pts.push({ x, y, level, h: xy2d(K, q(x), q(y)) });
  }
  pts.sort((a, b) => a.level - b.level || a.h - b.h);
  const B = blockOffsets(g, Dmax);
  const row = new Uint32Array(B[B.length - 1]);
  const levelStarts = [0];
  let p = 0;
  for (let d = 0; d <= Dmax; d++) {
    const m = d + g;
    const shift = 2 ** (2 * (K - m));
    for (let c = 0; c <= 4 ** m; c++) {
      while (p < pts.length && pts[p].level === d && Math.floor(pts[p].h / shift) < c) p++;
      row[B[d] + c] = p;
    }
    levelStarts.push(p);
  }
  const coords = new Float32Array(n * 2);
  pts.forEach((pt, i) => {
    coords[2 * i] = pt.x;
    coords[2 * i + 1] = pt.y;
  });
  const index: GeneIndex = {
    gene: 0,
    start: 0,
    end: n,
    g,
    Dmax,
    levelStart: (d) => levelStarts[d],
    levelEnd: (d) => levelStarts[d + 1],
    cellRange: (d, c) => [row[B[d] + c], row[B[d] + c + 1]],
    cellCount: (d, c) => row[B[d] + c + 1] - row[B[d] + c],
  };
  return { index, coords, extent, pts };
};

export interface FakeRequest {
  start: number;
  end: number;
  signal?: AbortSignal;
  resolve: () => void;
}

// Records every read; `manual` reads wait for resolve(), others land on the next tick.
export class FakeStore implements CoordsSource {
  requests: FakeRequest[] = [];
  manual = false;
  constructor(private coords: Float32Array) {}

  readCoords(start: number, end: number, signal?: AbortSignal): Promise<Float32Array> {
    return new Promise((resolve, reject) => {
      const done = () => resolve(this.coords.slice(2 * start, 2 * end));
      signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      const req = { start, end, signal, resolve: done };
      this.requests.push(req);
      if (!this.manual) setTimeout(done, 0);
    });
  }
}

export const settle = () => new Promise((r) => setTimeout(r, 5));
