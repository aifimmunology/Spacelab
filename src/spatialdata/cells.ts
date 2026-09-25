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
  shapesFiles: ParquetFile[];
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

export const tableRowCount = (store: SpatialDataStore, table: string): number => {
  const obs = store.nodes.get(`tables/${table}/obs`)?.attributes ?? {};
  const index = String(obs._index ?? '_index');
  return store.nodes.get(`tables/${table}/obs/${index}`)?.shape?.[0] ?? 0;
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

const layoutCache = new WeakMap<SpatialDataStore, Map<string, Promise<CellsLayout | null>>>();

const resolve = async (
  store: SpatialDataStore,
  elements?: SpatialDataElementNames,
): Promise<CellsLayout | null> => {
  const imageName = pickElement(store, 'images', elements?.image);
  const shapesName = pickElement(store, 'shapes', elements?.shapes);
  if (!imageName || !shapesName) return null;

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
    const obs = await nodeAttrs(store, `tables/${tableName}/obs`);
    await nodeAttrs(store, `tables/${tableName}/obs/${obs._index ?? '_index'}`);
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

// Obs columns worth offering as annotations: everything except the row
// identifiers — the obs index, the shapes join key, and the table's own
// region/instance linkage columns, none of which color anything meaningfully.
export const annotationColumns = (store: SpatialDataStore, layout: CellsLayout): string[] => {
  if (!layout.tableName) return [];
  const tableAttrs = store.nodes.get(`tables/${layout.tableName}`)?.attributes ?? {};
  const obsAttrs = store.nodes.get(`tables/${layout.tableName}/obs`)?.attributes ?? {};
  const exclude = new Set<string>(
    [
      obsAttrs._index ?? '_index',
      layout.join.mode === 'column' ? layout.join.column : null,
      tableAttrs.region_key,
      tableAttrs.instance_key,
    ].filter((c): c is string => typeof c === 'string'),
  );
  return obsColumns(store, layout.tableName).filter((c) => !exclude.has(c));
};
