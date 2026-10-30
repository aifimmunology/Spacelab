import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  type CellsLayout,
  chooseJoin,
  displayCellCount,
  resolveCellsLayout,
  tableRowCount,
} from './cells';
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

// The obs index as anndata writes it: a plain string array, or (newer anndata)
// a nullable-string-array group of values + mask, or a categorical.
type IndexEncoding = 'array' | 'nullable-string-array' | 'categorical';
const indexNodes = (nObs: number, encoding: IndexEncoding) => {
  const index = 'tables/table/obs/_index';
  if (encoding === 'array') {
    return [[index, { node_type: 'array', attributes: {}, shape: [nObs] }]] as const;
  }
  const child = encoding === 'categorical' ? 'codes' : 'values';
  return [
    [index, { node_type: 'group', attributes: { 'encoding-type': encoding } }],
    [`${index}/${child}`, { node_type: 'array', attributes: {}, shape: [nObs] }],
  ] as const;
};

const fakeStore = (nObs: number, encoding: IndexEncoding = 'array'): SpatialDataStore => ({
  url: URL_,
  zarrFormat: 3,
  rootAttrs: {},
  nodes: new Map<string, any>([
    ['tables/table/obs', { node_type: 'group', attributes: { _index: '_index' } }],
    ...indexNodes(nObs, encoding),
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

// Serves shapes.zarr/zarr.json (a zarr v3 group); anything else (the parquet) is
// recorded and 404s.
const stubFetch = (attrs: unknown) => {
  const other: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/shapes.zarr/zarr.json')) {
        return new Response(
          JSON.stringify({ zarr_format: 3, node_type: 'group', attributes: attrs }),
        );
      }
      other.push(url);
      return new Response('', { status: 404 });
    }),
  );
  return other;
};

describe('tableRowCount', () => {
  it.each(['array', 'nullable-string-array', 'categorical'] as const)(
    'counts the rows of a %s obs index',
    (encoding) => {
      expect(tableRowCount(fakeStore(170_057, encoding), 'table')).toBe(170_057);
    },
  );
});

describe('displayCellCount', () => {
  // Outlines that couldn't be joined to the table (e.g. a multi-region table):
  // drawn as the 12 shapes, but the data holds the table's rows.
  const unjoined = {
    shapesName: 'cell_boundaries',
    nShapes: 12,
    tableName: null,
    nObs: 0,
    join: { mode: 'none' },
    nCells: 12,
  } as unknown as CellsLayout;

  it('counts the cell table when there is one, joined or not', async () => {
    expect(await displayCellCount(fakeStore(9, 'nullable-string-array'), unjoined)).toBe(9);
  });

  it('falls back to the outlines without a table, or with an empty one', async () => {
    const noTable = { ...fakeStore(9), elements: { ...fakeStore(9).elements, tables: [] } };
    expect(await displayCellCount(noTable, unjoined)).toBe(12);
    expect(await displayCellCount(fakeStore(0), unjoined)).toBe(12);
  });
});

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

  it('joins a table whose obs index is a nullable-string-array', async () => {
    const other = stubFetch(SIDECAR_ATTRS);
    const layout = await resolveCellsLayout(fakeStore(3, 'nullable-string-array'));
    expect(other).toEqual([]);
    expect(layout).toMatchObject({ tableName: 'table', nCells: 3 });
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

describe('resolveCellsLayout with a zarr v2 shapes.zarr', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('ignores the old sidecar (.zattrs only) and reads the parquet', async () => {
    const other: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/shapes.zarr/.zattrs'))
          return new Response(JSON.stringify(SIDECAR_ATTRS));
        other.push(url);
        return new Response('', { status: 404 });
      }),
    );
    expect(await resolveCellsLayout(fakeStore(3))).toBeNull(); // parquet 404s here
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
