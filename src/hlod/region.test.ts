import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { type Affine2D, transformFlatInPlace } from '../utils/affine';
import { readRegion } from './region';
import type { FetchRange } from './shardReader';
import { HlodStore } from './store';
import type { Box } from './types';

const FIXTURES = path.resolve(__dirname, '../../tests/fixtures/hlod');

const fsFetch: FetchRange = async (req) => {
  const buf = await readFile(path.join(FIXTURES, req.url.replace(/^fixture:\/\//, '')));
  const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  if (req.suffixLength !== undefined) return bytes.subarray(bytes.length - req.suffixLength);
  return bytes.subarray(req.offset!, req.offset! + req.length!);
};

const open = async (name: string) =>
  HlodStore.open(
    `fixture://${name}`,
    JSON.parse(await readFile(path.join(FIXTURES, name, 'zarr.json'), 'utf8')),
    fsFetch,
  );

// Sorted "x,y" keys, so two point sets compare regardless of order.
const keys = (flat: Float32Array) => {
  const out: string[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) out.push(`${flat[i]},${flat[i + 1]}`);
  return out.sort();
};

const IDENTITY: Affine2D = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
const SCALED: Affine2D = { a: 2.5, b: 0, c: 0, d: 2.5, tx: 100, ty: -40 };

describe.each(['small-end.zarr', 'small-start.zarr'])('readRegion on %s', (name) => {
  it.each([
    ['identity', IDENTITY],
    ['scaled', SCALED],
  ])('matches a brute-force filter of the whole gene (%s transform)', async (_, toWorld) => {
    const store = await open(name);
    const { x0, y0, size } = store.extent;
    const corner = (x: number, y: number) => [
      toWorld.a * x + toWorld.b * y + toWorld.tx,
      toWorld.c * x + toWorld.d * y + toWorld.ty,
    ];
    const [wx0, wy0] = corner(x0, y0);
    const [wx1, wy1] = corner(x0 + size, y0 + size);
    const w = wx1 - wx0;
    let seed = 7;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const boxes: Box[] = [
      [wx0, wy0, wx1, wy1], // the whole extent
      [wx1 + 10, wy1 + 10, wx1 + 20, wy1 + 20], // outside it
      [wx0 + w * 0.5, wy0 + w * 0.5, wx0 + w * 0.5001, wy0 + w * 0.5001], // tiny
    ];
    for (let i = 0; i < 12; i++) {
      const bx = wx0 + rand() * w;
      const by = wy0 + rand() * w;
      const s = w * (0.02 + rand() * 0.5);
      boxes.push([bx, by, bx + s, by + s]);
    }
    for (let g = 0; g < store.genes.length; g++) {
      const [start, end] = store.geneRows(g);
      const all = await store.readCoords(start, end);
      transformFlatInPlace(all, toWorld);
      for (const box of boxes) {
        const want: number[] = [];
        for (let i = 0; i + 1 < all.length; i += 2) {
          const x = all[i];
          const y = all[i + 1];
          if (x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3]) want.push(x, y);
        }
        const got = await readRegion(store, g, box, toWorld);
        expect(keys(got)).toEqual(keys(new Float32Array(want)));
      }
    }
  });
});
