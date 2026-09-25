// Per-cell gene expression out of a SpatialData table's X, for the transcripts
// "Counts" and "Scores" views. X is usually CSR (row-major), where a gene
// column touches every row, so the matrix is read whole on first use and kept
// here — not on the main thread — for the dataset's lifetime. Dense and CSC
// matrices are sliced per column instead. Rows are table order, the same order
// the polygon worker's cells are in (see spatialdata/cells).
//
// Protocol
//   INIT   { rootUrl, uuid, elements }
//   COLUMN { requestId, gene }                       -> COLUMN_DONE { requestId, values|null }
//   SCORES { requestId, genes, weights, useZScore }  -> SCORES_DONE { requestId, scoreValues, scoreRange, missingGenes }
//   any failure -> ERROR { requestId, message }

import * as zarr from 'zarrita';
import { readDataFrameIndex } from '../spatialdata/annData';
import { type CsrMatrix, csrColumns } from '../spatialdata/csrColumns';
import { resolveCellsLayout } from '../spatialdata/cells';
import { openSpatialDataStore } from '../spatialdata/store';
import { createCellScoreAccumulator, resolveScoreGenes } from '../utils/cellScores';
import { toNumberArray } from '../utils/functions';

const ctx: Worker = self as any;

const SCORE_BATCH = 16;

interface Matrix {
  genes: string[];
  columns: (cols: number[]) => Promise<Float32Array[]>;
}

let matrix: Promise<Matrix> | null = null;
let initArgs: { rootUrl: string; uuid: string; elements?: any } | null = null;

const readWhole = async (loc: zarr.Location<zarr.Readable>, name: string) => {
  const arr = await zarr.open(loc.resolve(name), { kind: 'array' });
  return toNumberArray((await zarr.get(arr)).data as ArrayLike<number | bigint>);
};

const openMatrix = async (): Promise<Matrix> => {
  const { rootUrl, uuid, elements } = initArgs!;
  const store = await openSpatialDataStore(rootUrl, uuid, elements);
  // The table as joined to the cell outlines: its rows are the cells' order.
  const table = (await resolveCellsLayout(store, elements))?.tableName;
  if (!table) throw new Error('No table joined to the cell outlines; expression is unavailable');
  const root = zarr.root(new zarr.FetchStore(`${store.url}/tables/${table}`));
  const genes = await readDataFrameIndex(root.resolve('var'));

  const x = await zarr.open(root.resolve('X'));
  const encoding = (x.attrs as Record<string, unknown>)['encoding-type'];

  if (x instanceof zarr.Array) {
    return {
      genes,
      columns: (cols) =>
        Promise.all(
          cols.map(async (c) =>
            Float32Array.from((await zarr.get(x, [null, c])).data as ArrayLike<number>),
          ),
        ),
    };
  }

  const shape = (x.attrs as Record<string, unknown>).shape as [number, number];
  const xLoc = root.resolve('X');
  const [indptr, indices, data] = await Promise.all(
    ['indptr', 'indices', 'data'].map((n) => readWhole(xLoc, n)),
  );

  if (encoding === 'csc_matrix') {
    const [nRows] = shape;
    return {
      genes,
      columns: async (cols) =>
        cols.map((c) => {
          const out = new Float32Array(nRows);
          for (let k = indptr[c]; k < indptr[c + 1]; k++) out[indices[k]] += data[k];
          return out;
        }),
    };
  }
  if (encoding !== 'csr_matrix') throw new Error(`Unsupported X encoding '${String(encoding)}'`);
  const m: CsrMatrix = { indptr, indices, data, nRows: shape[0], nCols: shape[1] };
  return { genes, columns: async (cols) => csrColumns(m, cols) };
};

const getMatrix = () => {
  if (!matrix) {
    matrix = openMatrix();
    matrix.catch(() => {
      matrix = null; // allow a retry on the next request
    });
  }
  return matrix;
};

ctx.onmessage = async (e: MessageEvent) => {
  const msg = e.data || {};
  try {
    if (msg.type === 'INIT') {
      initArgs = { rootUrl: msg.rootUrl, uuid: msg.uuid, elements: msg.elements };
      return;
    }
    if (!initArgs) return;
    const m = await getMatrix();

    if (msg.type === 'COLUMN') {
      const col = m.genes.indexOf(msg.gene);
      if (col === -1) {
        ctx.postMessage({ type: 'COLUMN_DONE', requestId: msg.requestId, values: null });
        return;
      }
      const [values] = await m.columns([col]);
      ctx.postMessage({ type: 'COLUMN_DONE', requestId: msg.requestId, values }, [values.buffer]);
      return;
    }

    if (msg.type === 'SCORES') {
      const { resolved, missingGenes } = resolveScoreGenes(m.genes, msg.genes, msg.weights);
      if (resolved.length === 0) {
        const scoreValues = new Float32Array(0);
        ctx.postMessage({
          type: 'SCORES_DONE',
          requestId: msg.requestId,
          scoreValues,
          scoreRange: [0, 1],
          missingGenes,
        });
        return;
      }
      // Batched so a long signature never holds every dense column at once
      // (16 x 1M cells = 64 MB); each batch is still one pass over the nonzeros.
      const scores = createCellScoreAccumulator(!!msg.useZScore);
      for (let i = 0; i < resolved.length; i += SCORE_BATCH) {
        const part = resolved.slice(i, i + SCORE_BATCH);
        const cols = await m.columns(part.map((r) => r.col));
        cols.forEach((values, j) => {
          scores.add(values, part[j].weight);
        });
      }
      const { scoreValues, scoreRange } = scores.result();
      ctx.postMessage(
        { type: 'SCORES_DONE', requestId: msg.requestId, scoreValues, scoreRange, missingGenes },
        [scoreValues.buffer],
      );
    }
  } catch (err) {
    console.error(err);
    ctx.postMessage({
      type: 'ERROR',
      requestId: msg.requestId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
