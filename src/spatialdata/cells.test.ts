import { afterEach, describe, it, expect, vi } from 'vitest';
import { chooseJoin, resolveCellsLayout } from './cells';
import { fetchByteLength, type SpatialDataStore } from './store';

describe('chooseJoin', () => {
  it("joins on the obs column named like the shapes' index", () => {
    expect(chooseJoin('cell_id', 10, ['cell_id', 'cell_area'], 12)).toEqual({
      mode: 'column',
      column: 'cell_id',
    });
  });

  it('falls back to row order only when the counts match', () => {
    expect(chooseJoin('cell_id', 10, ['cell_area'], 10)).toEqual({ mode: 'order' });
    expect(chooseJoin(null, 10, ['cell_area'], 10)).toEqual({ mode: 'order' });
  });

  it('gives up on annotating rather than mis-assigning rows', () => {
    expect(chooseJoin('cell_id', 10, ['cell_area'], 12)).toEqual({ mode: 'none' });
    expect(chooseJoin('cell_id', 10, [], 0)).toEqual({ mode: 'none' });
  });
});

const URL_ = 'https://bucket.example/t-spatial-viz.zarr';

const fakeStore = (nObs: number): SpatialDataStore => ({
  url: URL_,
  zarrFormat: 3,
  rootAttrs: {},
  nodes: new Map([
    ['tables/table/obs', { node_type: 'group', attributes: { _index: '_index' } }],
    ['tables/table/obs/_index', { node_type: 'array', attributes: {}, shape: [nObs] }],
  ]),
  elements: {
    images: ['morphology_focus'],
    labels: [],
    shapes: ['cell_boundaries'],
    points: [],
    tables: ['table'],
  },
});

const SIDECAR_ATTRS = {
  polygon_offset: 50,
  number_cells: 3,
  table: 'table',
  join: { mode: 'column', column: 'cell_id' },
  n_shapes: 3,
  shapes_index_column: 'cell_id',
};

// Serves shapes.zarr/.zattrs; anything else (the parquet) is recorded and 404s.
const stubFetch = (attrs: unknown) => {
  const other: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/shapes.zarr/.zattrs')) return new Response(JSON.stringify(attrs));
      other.push(url);
      return new Response('', { status: 404 });
    }),
  );
  return other;
};

describe('resolveCellsLayout with a prepped shapes.zarr', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('lays cells out from the sidecar without reading shapes.parquet', async () => {
    const other = stubFetch(SIDECAR_ATTRS);
    const layout = await resolveCellsLayout(fakeStore(3));
    expect(other).toEqual([]);
    expect(layout).toMatchObject({
      shapesName: 'cell_boundaries',
      tableName: 'table',
      join: { mode: 'column', column: 'cell_id' },
      nCells: 3,
      shapesFiles: [],
    });
  });

  it('falls back to the parquet when the table no longer matches the sidecar', async () => {
    const other = stubFetch(SIDECAR_ATTRS);
    expect(await resolveCellsLayout(fakeStore(4))).toBeNull(); // parquet 404s here
    expect(other.some((u) => u.includes('shapes.parquet'))).toBe(true);
  });

  it('ignores a sidecar written before the layout was recorded', async () => {
    const { join: _join, ...old } = SIDECAR_ATTRS;
    const other = stubFetch(old);
    await resolveCellsLayout(fakeStore(3));
    expect(other.some((u) => u.includes('shapes.parquet'))).toBe(true);
  });
});

describe('fetchByteLength', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reports a CORS-hidden Content-Range instead of a 1-byte file', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === 'HEAD') throw new TypeError('CORS');
        return new Response('x', { status: 206 }); // no readable Content-Range
      }),
    );
    await expect(fetchByteLength(`${URL_}/shapes.parquet`)).rejects.toThrow(/Content-Range/);
  });
});
