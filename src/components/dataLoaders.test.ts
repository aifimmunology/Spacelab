import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadCellCount, loadCellRowCount, loadCellsInfo } from './dataLoaders';

// A throwaway zarr v2 store served over HTTP, so the real FetchStore code path runs.
// Both tissues record 84,665 cells in cells/.zattrs; "stale" really has 67,778 obs
// rows (cells were dropped in prep), "bare" has no obs group at all.
const zattrs = { major_version: 6, minor_version: 0, number_cells: 84665, spatial_units: 'µm' };
const files: Record<string, unknown> = {
  '/stale-spatial-viz.zarr/cells/.zgroup': { zarr_format: 2 },
  '/stale-spatial-viz.zarr/cells/.zattrs': zattrs,
  '/stale-spatial-viz.zarr/cells/obs/.zgroup': { zarr_format: 2 },
  '/stale-spatial-viz.zarr/cells/obs/.zattrs': { _index: 'cell_id', 'column-order': [] },
  '/stale-spatial-viz.zarr/cells/obs/cell_id/.zarray': {
    zarr_format: 2,
    shape: [67778],
    chunks: [67778],
    dtype: '<i4',
    compressor: null,
    fill_value: 0,
    filters: null,
    order: 'C',
  },
  '/bare-spatial-viz.zarr/cells/.zgroup': { zarr_format: 2 },
  '/bare-spatial-viz.zarr/cells/.zattrs': zattrs,
};

let server: Server;
let root: string;
beforeAll(async () => {
  server = createServer((req, res) => {
    const body = files[req.url ?? ''];
    if (body === undefined) {
      res.writeHead(404).end();
    } else {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  root = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
});

describe('cell count', () => {
  it('reads the real cell count from the obs index, not the stale cells/ attr', async () => {
    expect(await loadCellRowCount(root, 'stale')).toBe(67778);
  });

  it('corrects number_cells in the info the Data info tab shows, keeping the other attrs', async () => {
    const info = await loadCellsInfo(root, 'stale');
    expect(info.number_cells).toBe(67778);
    expect(info.major_version).toBe(6);
    expect(info.spatial_units).toBe('µm');
  });

  it('gives the "None" (all cells) annotation the real count too', async () => {
    expect(await loadCellCount(root, 'stale')).toBe(67778);
  });

  it('falls back to the attr when the obs index cannot be read', async () => {
    expect(await loadCellRowCount(root, 'bare')).toBeNull();
    expect((await loadCellsInfo(root, 'bare')).number_cells).toBe(84665);
    expect(await loadCellCount(root, 'bare')).toBe(84665);
  });
});
