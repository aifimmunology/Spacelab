import type { AddressInfo } from 'node:net';
import path from 'node:path';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import expected from '../fixtures/hlod/expected.json';
import { httpFetchRange } from '../../src/hlod/shardReader';
import { HlodStore, probeHlodStore } from '../../src/hlod/store';

// The Hilbert LOD reader over real HTTP Range requests (suffix ranges for an
// end-located shard index, offset ranges otherwise), served the way server.js
// serves DATA_DIR.
const FIXTURES = path.resolve(__dirname, '../fixtures/hlod');

describe('over HTTP (express.static, as server.js serves data)', () => {
  let base = '';
  let server: ReturnType<ReturnType<typeof express>['listen']>;
  beforeAll(async () => {
    const app = express();
    app.use(express.static(FIXTURES));
    await new Promise<void>((r) => {
      server = app.listen(0, () => r());
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server?.close());

  it('opens via suffix and offset ranges and matches the file reader', async () => {
    for (const name of ['small-end.zarr', 'small-start.zarr']) {
      expect(await probeHlodStore(`${base}/${name}`)).not.toBeNull();
      const store = await HlodStore.open(`${base}/${name}`, undefined, httpFetchRange);
      const [s, e] = store.geneRows(2);
      const xy = await store.readCoords(s, e);
      expect(xy.reduce((a, v) => a + v, 0)).toBeCloseTo(expected.coord_sums[2], 0);
    }
    expect(await probeHlodStore(`${base}/missing.zarr`)).toBeNull();
  });
});
