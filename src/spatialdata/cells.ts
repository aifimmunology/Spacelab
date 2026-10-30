// How a SpatialData store's cells line up: which shapes element outlines them,
// which table annotates them, and how rows of one map onto the other.
// Everything downstream indexes cells in TABLE order — the polygon worker
// receives outlines already permuted into it — so annotation and expression
// columns can be used as read, with no per-column reordering.
// Resolved from metadata alone (consolidated attrs + the shapes footer), so the
// polygon worker and the main-thread annotation reads reach the same answer.

import type { SpatialDataElementNames } from '../config/types';
import { keyValue, openParquet, pandasIndexColumn, rowCount } from './parquet';
import {
  type ParquetFile,
  type SpatialDataStore,
  fetchGroupAttrs,
  nodeAttrs,
  pickElement,
  resolveParquetFiles,
} from './store';

export type CellJoin =
  // shapes' index values appear in this obs column
  | { mode: 'column'; column: string }
  // same length, no shared key: rows are assumed to correspond
  | { mode: 'order' }
  // no usable table: cells are the shapes, unannotated
  | { mode: 'none' };

export interface CellsLayout {
  imageName: string;
  shapesName: string;
  shapesFiles: ParquetFile[]; // empty when the layout came from shapes.zarr
  geometryColumn: string;
  shapesIndexColumn: string | null;
  nShapes: number;
  tableName: string | null;
  nObs: number;
  join: CellJoin;
  nCells: number; // cells as the app counts them (table rows when joined)
}

const obsColumns = (store: SpatialDataStore, table: string): string[] => {
  const attrs = store.nodes.get(`tables/${table}/obs`)?.attributes ?? {};
  return Array.isArray(attrs['column-order']) ? attrs['column-order'] : [];
};

// The array holding an obs column's rows: the column itself, or for anndata's
// group encodings the child sized like it (categorical: codes; nullable-*: values).
const columnRowsPath = (store: SpatialDataStore, path: string): string => {
  const encoding = store.nodes.get(path)?.attributes?.['encoding-type'];
  if (encoding === 'categorical') return `${path}/codes`;
  if (typeof encoding === 'string' && encoding.startsWith('nullable-')) return `${path}/values`;
  return path;
};

const obsIndexPath = (store: SpatialDataStore, table: string): string => {
  const obs = store.nodes.get(`tables/${table}/obs`)?.attributes ?? {};
  return `tables/${table}/obs/${String(obs._index ?? '_index')}`;
};

export const tableRowCount = (store: SpatialDataStore, table: string): number =>
  store.nodes.get(columnRowsPath(store, obsIndexPath(store, table)))?.shape?.[0] ?? 0;

// Without consolidated metadata, fetches the nodes tableRowCount reads.
const loadTableRowNodes = async (store: SpatialDataStore, table: string) => {
  await nodeAttrs(store, `tables/${table}/obs`);
  const index = obsIndexPath(store, table);
  await nodeAttrs(store, index);
  const rows = columnRowsPath(store, index);
  if (rows !== index) await nodeAttrs(store, rows);
};

// Cells as the data counts them, for display (the tissue's Data Info): the rows
// of the cell table when the store has one, whether or not its rows could be
// joined to the outlines, else the outlines. Drawing uses layout.nCells instead.
export const displayCellCount = async (
  store: SpatialDataStore,
  layout: CellsLayout,
  elements?: SpatialDataElementNames,
): Promise<number> => {
  const table = pickElement(store, 'tables', elements?.table);
  if (!table) return layout.nShapes;
  await loadTableRowNodes(store, table);
  return tableRowCount(store, table) || layout.nShapes;
};

export const chooseJoin = (
  shapesIndexColumn: string | null,
  nShapes: number,
  obsColumnNames: string[],
  nObs: number,
): CellJoin => {
  if (nObs === 0) return { mode: 'none' };
  if (shapesIndexColumn && obsColumnNames.includes(shapesIndexColumn)) {
    return { mode: 'column', column: shapesIndexColumn };
  }
  return nObs === nShapes ? { mode: 'order' } : { mode: 'none' };
};

// The layout data/prep_spatialdata.py recorded in shapes.zarr's zarr.json, used as
// is when it still describes this store: then shapes.parquet is never read,
// which matters on hosts whose CORS policy blocks the footer probe. Anything
// missing or stale (table renamed, row count changed) falls back to the parquet.
const layoutFromSidecar = async (
  store: SpatialDataStore,
  imageName: string,
  shapesName: string,
  requestedTable: string | null,
): Promise<CellsLayout | null> => {
  const attrs = await fetchGroupAttrs(`${store.url}/shapes/${shapesName}/shapes.zarr`);
  if (!attrs) return null;
  const join = attrs.join as CellJoin | undefined;
  if (!join || typeof attrs.number_cells !== 'number' || typeof attrs.n_shapes !== 'number') {
    return null; // absent, or written before prep recorded the layout
  }
  const tableName: string | null = join.mode === 'none' ? null : (attrs.table ?? null);
  if (tableName !== null && tableName !== requestedTable) return null;
  if (tableName) {
    await loadTableRowNodes(store, tableName);
    if (tableRowCount(store, tableName) !== attrs.number_cells) return null;
  }
  return {
    imageName,
    shapesName,
    shapesFiles: [],
    geometryColumn: 'geometry',
    shapesIndexColumn: attrs.shapes_index_column ?? null,
    nShapes: attrs.n_shapes,
    tableName,
    nObs: tableName ? attrs.number_cells : 0,
    join,
    nCells: attrs.number_cells,
  };
};

const layoutCache = new WeakMap<SpatialDataStore, Map<string, Promise<CellsLayout | null>>>();

const resolve = async (
  store: SpatialDataStore,
  elements?: SpatialDataElementNames,
): Promise<CellsLayout | null> => {
  const imageName = pickElement(store, 'images', elements?.image);
  const shapesName = pickElement(store, 'shapes', elements?.shapes);
  if (!imageName || !shapesName) return null;
  const fromSidecar = await layoutFromSidecar(
    store,
    imageName,
    shapesName,
    pickElement(store, 'tables', elements?.table),
  );
  if (fromSidecar) return fromSidecar;

  const shapesFiles = await resolveParquetFiles(`${store.url}/shapes/${shapesName}/shapes.parquet`);
  if (shapesFiles.length === 0) return null;
  const { metadata } = await openParquet(shapesFiles[0]);
  let geometryColumn = 'geometry';
  try {
    geometryColumn = JSON.parse(keyValue(metadata, 'geo') ?? '{}').primary_column ?? 'geometry';
  } catch {
    // not GeoParquet metadata: keep the spatialdata default column name
  }
  const shapesIndexColumn = pandasIndexColumn(metadata);
  let nShapes = rowCount(metadata);
  for (const f of shapesFiles.slice(1)) nShapes += rowCount((await openParquet(f)).metadata);

  const tableName = pickElement(store, 'tables', elements?.table);
  if (tableName) {
    // No-ops with consolidated metadata; otherwise fetches what tableRowCount reads.
    await nodeAttrs(store, `tables/${tableName}`);
    await loadTableRowNodes(store, tableName);
  }
  const nObs = tableName ? tableRowCount(store, tableName) : 0;
  // A table annotating several regions (e.g. concatenated samples) holds rows
  // for all of them, and ids can repeat across regions; joining by id alone
  // would color cells with another region's values. Until rows are subset by
  // region_key, such a table is left unjoined.
  const region = tableName ? store.nodes.get(`tables/${tableName}`)?.attributes?.region : null;
  const multiRegion = Array.isArray(region) && region.length > 1;
  if (multiRegion) {
    console.warn(
      `SpatialData: table '${tableName}' annotates ${region.length} regions; ` +
        'cells are shown unannotated.',
    );
  }
  const join = multiRegion
    ? ({ mode: 'none' } as const)
    : chooseJoin(shapesIndexColumn, nShapes, tableName ? obsColumns(store, tableName) : [], nObs);
  if (join.mode === 'order') {
    console.warn(
      `SpatialData: table '${tableName}' shares no id column with shapes '${shapesName}'; ` +
        'assuming both are in the same cell order.',
    );
  }
  return {
    imageName,
    shapesName,
    shapesFiles,
    geometryColumn,
    shapesIndexColumn,
    nShapes,
    tableName: join.mode === 'none' ? null : tableName,
    nObs,
    join,
    nCells: join.mode === 'none' ? nShapes : nObs,
  };
};

export const resolveCellsLayout = (
  store: SpatialDataStore,
  elements?: SpatialDataElementNames,
): Promise<CellsLayout | null> => {
  let perStore = layoutCache.get(store);
  if (!perStore) {
    perStore = new Map();
    layoutCache.set(store, perStore);
  }
  const key = JSON.stringify(elements ?? {});
  let p = perStore.get(key);
  if (!p) {
    p = resolve(store, elements);
    p.catch(() => perStore!.delete(key));
    perStore.set(key, p);
  }
  return p;
};

// Every obs column of the joined table (its column-order, which leaves out the
// index). The manifest's obsColumnsToKeep is the only filter, applied by the
// cells layer.
export const annotationColumns = (store: SpatialDataStore, layout: CellsLayout): string[] =>
  layout.tableName ? obsColumns(store, layout.tableName) : [];
