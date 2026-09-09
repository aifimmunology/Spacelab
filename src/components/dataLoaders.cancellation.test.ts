import { beforeEach, describe, expect, it, vi } from 'vitest';

const zarrMock = vi.hoisted(() => ({
  stores: [] as Array<{ url: string; options?: { overrides?: RequestInit } }>,
  geneNames: ['GeneA', 'GeneB'],
  arrayShape: [2, 2],
  arrayChunks: [2, 1],
  open: vi.fn(),
  get: vi.fn(),
}));

vi.mock('zarrita', () => ({
  FetchStore: class {
    url: string;
    options?: { overrides?: RequestInit };

    constructor(url: string, options?: { overrides?: RequestInit }) {
      this.url = url;
      this.options = options;
      zarrMock.stores.push(this);
    }
  },
  slice: (start: number, stop: number) => ({ start, stop, step: null }),
  open: zarrMock.open,
  get: zarrMock.get,
}));

import { clearCellExpressionCache, loadCellScores } from '../workers/cellScores';

describe('loadCellScores cancellation', () => {
  beforeEach(() => {
    zarrMock.stores.length = 0;
    zarrMock.geneNames = ['GeneA', 'GeneB'];
    zarrMock.arrayShape = [2, 2];
    zarrMock.arrayChunks = [2, 1];
    zarrMock.open.mockReset();
    zarrMock.get.mockReset();
    clearCellExpressionCache();
    zarrMock.open.mockImplementation(async (store, options) =>
      options.kind === 'group'
        ? { kind: 'group', attrs: { X_gene_names: zarrMock.geneNames } }
        : {
            kind: 'array',
            store,
            shape: zarrMock.arrayShape,
            chunks: zarrMock.arrayChunks,
          },
    );
  });

  it('threads the AbortSignal through every score FetchStore', async () => {
    zarrMock.get
      .mockResolvedValueOnce({ data: new Float32Array([1, 2]) })
      .mockResolvedValueOnce({ data: new Float32Array([3, 4]) });
    const controller = new AbortController();

    const result = await loadCellScores(
      '/data',
      'dataset',
      ['GeneA', 'GeneB'],
      {},
      false,
      controller.signal,
    );

    expect(zarrMock.stores).toHaveLength(2);
    for (const store of zarrMock.stores) {
      expect(store.options?.overrides?.signal).toBe(controller.signal);
    }
    expect(Array.from(result.scoreValues)).toEqual([2, 3]);
    expect(result.scoreRange).toEqual([2, 3]);
  });

  it('stops CPU scoring after yielding to an abort', async () => {
    const values = new Float32Array(300_000).fill(1);
    zarrMock.arrayShape = [300_000, 2];
    zarrMock.arrayChunks = [65_536, 1];
    zarrMock.get.mockResolvedValue({ data: values });
    const controller = new AbortController();

    const pending = loadCellScores(
      '/data',
      'dataset',
      ['GeneA', 'GeneB'],
      {},
      false,
      controller.signal,
    );
    setTimeout(() => controller.abort(), 0);

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(zarrMock.get).toHaveBeenCalledTimes(1);
  });

  it('fetches a legacy five-gene storage chunk once for genes in the same chunk', async () => {
    zarrMock.geneNames = ['GeneA', 'GeneB', 'GeneC', 'GeneD', 'GeneE', 'GeneF'];
    zarrMock.arrayShape = [2, 6];
    zarrMock.arrayChunks = [2, 5];
    zarrMock.get.mockResolvedValue({
      data: new Float32Array([1, 3, 0, 0, 0, 2, 4, 0, 0, 0]),
      shape: [2, 5],
      stride: [5, 1],
    });

    const result = await loadCellScores('/data', 'legacy-dataset', ['GeneA', 'GeneB'], {});

    expect(zarrMock.get).toHaveBeenCalledTimes(1);
    expect(zarrMock.get.mock.calls[0][1]).toEqual([null, { start: 0, stop: 5, step: null }]);
    expect(Array.from(result.scoreValues)).toEqual([2, 3]);
  });

  it('reuses a bounded decoded column cache across repeated score requests', async () => {
    zarrMock.get.mockResolvedValue({
      data: new Float32Array([1, 2]),
      shape: [2, 1],
      stride: [1, 1],
    });

    await loadCellScores('/data', 'dataset', ['GeneA'], {}, false);
    await loadCellScores('/data', 'dataset', ['GeneA'], {}, false);

    expect(zarrMock.get).toHaveBeenCalledTimes(1);
  });
});
