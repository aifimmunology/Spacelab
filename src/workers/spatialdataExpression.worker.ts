// Per-cell gene expression out of a SpatialData table's X, for the transcripts
// "Counts" and "Scores" views. X must be dense or CSC, where a gene column is
// one contiguous read; CSR (row-major) is refused, since a column would touch
// every row and mean holding the whole matrix. data/prep_spatialdata.py flags
// a CSR X. Rows are table order, the same order the polygon worker's cells are
// in (see spatialdata/cells).
//
// Protocol
//   INIT   { rootUrl, uuid, elements }
//   COLUMN { requestId, gene }                       -> COLUMN_DONE { requestId, values|null }
//   SCORES { requestId, genes, weights, useZScore }  -> SCORES_DONE { requestId, scoreValues, scoreRange, missingGenes }
//   any failure -> ERROR { requestId, message }

import * as zarr from 'zarrita';
import { readDataFrameIndex } from '../spatialdata/annData';
import { resolveCellsLayout } from '../spatialdata/cells';
import { openSpatialDataStore } from '../spatialdata/store';
import { createCellScoreAccumulator, resolveScoreGenes } from '../utils/cellScores';
import { toNumberArray } from '../utils/functions';

const ctx: Worker = self as any;

const SCORE_BATCH = 16;

// A dense X column read touches every row chunk, so recent columns are kept: flipping
// between genes on the UMAP would otherwise re-read (and re-decode) them each time.
const COLUMN_CACHE_LIMIT = 4;
const columnCache = new Map<number, Float32Array>();

interface Matrix {
  genes: string[];
  columns: (cols: number[]) => Promise<Float32Array[]>;
}

let matrix: Promise<Matrix> | null = null;
let initArgs: { rootUrl: string; uuid: string; elements?: any } | null = null;

const readRange = async (arr: zarr.Array<zarr.DataType>, start: number, stop: number) =>
  toNumberArray(
    (await zarr.get(arr, [zarr.slice(start, stop)])).data as ArrayLike<number | bigint>,
  );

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

  if (encoding !== 'csc_matrix') {
    throw new Error(
      `Table '${table}' X is ${String(encoding)}; expression needs a dense or CSC X ` +
        '(see data/prep_spatialdata.py)',
    );
  }
  // indptr is one entry per gene, so it is read once; each column then reads
  // only its own run of indices/data.
  const [nRows] = (x.attrs as Record<string, unknown>).shape as [number, number];
  const xLoc = root.resolve('X');
  const [indptrArr, indicesArr, dataArr] = await Promise.all(
    ['indptr', 'indices', 'data'].map((n) => zarr.open(xLoc.resolve(n), { kind: 'array' })),
  );
  const indptr = toNumberArray((await zarr.get(indptrArr)).data as ArrayLike<number | bigint>);
  return {
    genes,
    columns: (cols) =>
      Promise.all(
        cols.map(async (c) => {
          const out = new Float32Array(nRows);
          const [start, stop] = [indptr[c], indptr[c + 1]];
          if (stop === start) return out;
          const [indices, data] = await Promise.all([
            readRange(indicesArr, start, stop),
            readRange(dataArr, start, stop),
          ]);
          // += sums duplicate entries, matching scipy.
          for (let k = 0; k < indices.length; k++) out[indices[k]] += data[k];
          return out;
        }),
      ),
  };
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
      let column = columnCache.get(col);
      if (column) {
        columnCache.delete(col);
      } else {
        [column] = await m.columns([col]);
      }
      columnCache.set(col, column);
      while (columnCache.size > COLUMN_CACHE_LIMIT) {
        columnCache.delete(columnCache.keys().next().value!);
      }
      // The copy is transferred; the cached original stays for the next request.
      const values = column.slice();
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
