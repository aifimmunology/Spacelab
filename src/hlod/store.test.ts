import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import expected from '../../tests/fixtures/hlod/expected.json';
import type { ByteRequest, FetchRange } from './shardReader';
import { HlodStore } from './store';

const FIXTURES = path.resolve(__dirname, '../../tests/fixtures/hlod');

// File-backed range reads, recording each request.
const fsFetch =
  (log: ByteRequest[]): FetchRange =>
  async (req) => {
    log.push(req);
    const file = path.join(FIXTURES, req.url.replace(/^fixture:\/\//, ''));
    let buf: Buffer;
    try {
      buf = await readFile(file);
    } catch {
      return null;
    }
    const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    if (req.suffixLength !== undefined) return bytes.subarray(bytes.length - req.suffixLength);
    return bytes.subarray(req.offset!, req.offset! + req.length!);
  };

const rootMeta = async (name: string) =>
  JSON.parse(await readFile(path.join(FIXTURES, name, 'zarr.json'), 'utf8'));

describe.each(['small-end.zarr', 'small-start.zarr'])('HlodStore on %s', (name) => {
  it('reads the offsets, the cell index and every gene exactly', async () => {
    const log: ByteRequest[] = [];
    const store = await HlodStore.open(`fixture://${name}`, await rootMeta(name), fsFetch(log));
    expect(store.genes).toEqual(expected.genes);
    expect(store.Dmax).toBe(expected.Dmax);
    expect(store.geneOffsets).toEqual(expected.gene_offsets);
    expect(store.levelOffsets).toEqual(expected.level_offsets);
    for (let g = 0; g < store.genes.length; g++) {
      const index = await store.geneIndex(g);
      const row = expected.cell_index[g];
      const B = store.B;
      for (let d = 0; d <= store.Dmax; d++) {
        expect(index.levelStart(d)).toBe(expected.level_offsets[g][d]);
        for (const c of [0, 1, 4 ** (d + store.g) - 1]) {
          expect(index.cellCount(d, c)).toBe(row[B[d] + c + 1] - row[B[d] + c]);
        }
      }
      const [s, e] = store.geneRows(g);
      const xy = await store.readCoords(s, e);
      expect(xy.length).toBe(2 * (e - s));
      expect(xy.reduce((a, v) => a + v, 0)).toBeCloseTo(expected.coord_sums[g], 0);
    }
    expect(Array.from(await store.readCoords(0, 4))).toEqual(
      expected.first_rows.flat().map(Math.fround),
    );
  });

  it('reads a row range as one request per shard, after one index read per shard', async () => {
    const log: ByteRequest[] = [];
    const store = await HlodStore.open(`fixture://${name}`, await rootMeta(name), fsFetch(log));
    log.length = 0;
    // shard = 8192 rows: rows 8000..8400 cross the first shard boundary.
    await store.readCoords(8000, 8400);
    const coordReads = log.filter((r) => r.url.includes('/coords/'));
    const indexReads = coordReads.filter((r) =>
      r.suffixLength !== undefined ? true : r.offset === 0 && r.length === 16 * 8 + 4,
    );
    expect(indexReads).toHaveLength(2);
    expect(coordReads.length - indexReads.length).toBe(2);
    log.length = 0;
    await store.readCoords(100, 3000); // cached index, one shard
    expect(log).toHaveLength(1);
    expect(log[0].length).toBe(2900 * 8);
  });
});
