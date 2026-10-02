// One-shot worker: a SpatialData shapes element (GeoParquet) -> the flat,
// fixed-stride polygon array usePolygonData produces for the allen format,
// already in world space and permuted into table order (see spatialdata/cells).
// The result is transferred, not cloned; the caller hands it on to the polygon
// worker exactly like the allen vertex array.
//
// Protocol
//   LOAD { rootUrl, uuid, elements }
//     -> DONE  { polygonCoords, polygonOffset, nCells, nMissing, nUnmatched }
//     -> ERROR { message }

import * as zarr from 'zarrita';
import { readStringColumn } from '../spatialdata/annData';
import { resolveCellsLayout } from '../spatialdata/cells';
import { openParquet, readRowGroups } from '../spatialdata/parquet';
import { elementToWorld, openSpatialDataStore, resolveParquetFiles } from '../spatialdata/store';
import { flattenWkbPolygons, joinIndex } from '../spatialdata/wkbPolygons';

const ctx: Worker = self as any;

ctx.onmessage = async (e: MessageEvent) => {
  const { rootUrl, uuid, elements } = e.data;
  try {
    const store = await openSpatialDataStore(rootUrl, uuid, elements);
    const layout = await resolveCellsLayout(store, elements);
    if (!layout) throw new Error('No shapes element to draw cells from');

    const affine = await elementToWorld(store, layout.imageName, `shapes/${layout.shapesName}`);
    const columns = [layout.geometryColumn];
    if (layout.join.mode === 'column' && layout.shapesIndexColumn) {
      columns.push(layout.shapesIndexColumn);
    }

    const wkbs: Uint8Array[] = [];
    const shapeIds: unknown[] = [];
    // A layout read from shapes.zarr's attrs never located the parquet.
    const files = layout.shapesFiles.length
      ? layout.shapesFiles
      : await resolveParquetFiles(`${store.url}/shapes/${layout.shapesName}/shapes.parquet`);
    for (const f of files) {
      const pq = await openParquet(f);
      await readRowGroups(pq, columns, (cols) => {
        const geom = cols[layout.geometryColumn];
        for (let i = 0; i < geom.length; i++) wkbs.push(geom[i]);
        const ids = layout.shapesIndexColumn ? cols[layout.shapesIndexColumn] : undefined;
        if (ids) for (let i = 0; i < ids.length; i++) shapeIds.push(ids[i]);
      });
    }

    let destIndex: Int32Array | null = null;
    let nUnmatched = 0;
    if (layout.join.mode === 'column') {
      const obs = zarr.root(new zarr.FetchStore(`${store.url}/tables/${layout.tableName}/obs`));
      const tableIds = await readStringColumn(obs, layout.join.column);
      ({ destIndex, nUnmatched } = joinIndex(shapeIds, tableIds));
    }

    const { coords, polygonOffset, nMissing } = flattenWkbPolygons(
      wkbs,
      affine,
      destIndex,
      layout.nCells,
    );
    ctx.postMessage(
      {
        type: 'DONE',
        polygonCoords: coords,
        polygonOffset,
        nCells: layout.nCells,
        nMissing,
        nUnmatched,
      },
      [coords.buffer],
    );
  } catch (err) {
    console.error(err);
    ctx.postMessage({ type: 'ERROR', message: err instanceof Error ? err.message : String(err) });
  }
};
