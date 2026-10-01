// Prep-time sidecars written by data/prep_spatialdata.py next to a store's own
// files, in the allen format's layouts so the allen readers can serve them:
//   shapes/<shapes>/shapes.zarr   like cells/       (uns/polygon_vertices)
//   points/<points>/points.zarr   like transcripts/ (positions, q_scores, density)
//   images/thumbnail.png          the landing-page card
// Coordinates stay in each element's units; `toWorld` is the element's
// SpatialData transform to image pixels. A store without sidecars still loads
// from its parquet files, just slower.

import type { SpatialDataElementNames, ZarrGroupSource } from '../config/types';
import { resolveCellsLayout } from './cells';
import { elementToWorld, pickElement, type SpatialDataStore } from './store';

export const SPATIALDATA_THUMBNAIL_PATH = 'images/thumbnail.png';

export interface SpatialDataSidecars {
  cells: ZarrGroupSource | null;
  transcripts: (ZarrGroupSource & { numberRnas: number }) | null;
}

const zattrs = async (url: string): Promise<Record<string, any> | null> => {
  try {
    const res = await fetch(`${url}/.zattrs`);
    if (!res.ok) return null;
    return JSON.parse(await res.text());
  } catch {
    return null; // absent, or the SPA fallback HTML for a missing file
  }
};

const resolveCells = async (
  store: SpatialDataStore,
  elements?: SpatialDataElementNames,
): Promise<ZarrGroupSource | null> => {
  const layout = await resolveCellsLayout(store, elements);
  if (!layout) return null;
  const path = `shapes/${layout.shapesName}`;
  const url = `${store.url}/${path}/shapes.zarr`;
  const attrs = await zattrs(url);
  if (!attrs) return null;
  // The sidecar is in cell (table) order; if the table changed since prep, or
  // the manifest picks another table, its rows no longer line up.
  if (attrs.number_cells !== layout.nCells) {
    console.warn(
      `SpatialData: ${path}/shapes.zarr has ${attrs.number_cells} cells, the store ` +
        `${layout.nCells}; reading outlines from shapes.parquet. Re-run prep_spatialdata.py.`,
    );
    return null;
  }
  return { url, toWorld: await elementToWorld(store, layout.imageName, path) };
};

const resolveTranscripts = async (
  store: SpatialDataStore,
  elements?: SpatialDataElementNames,
): Promise<SpatialDataSidecars['transcripts']> => {
  const points = pickElement(store, 'points', elements?.points);
  const image = pickElement(store, 'images', elements?.image);
  if (!points || !image) return null;
  const path = `points/${points}`;
  const url = `${store.url}/${path}/points.zarr`;
  const attrs = await zattrs(url);
  if (!attrs) return null;
  return {
    url,
    toWorld: await elementToWorld(store, image, path),
    numberRnas: Number(attrs.number_rnas) || 0,
  };
};

const cache = new WeakMap<SpatialDataStore, Map<string, Promise<SpatialDataSidecars>>>();

export const resolveSidecars = (
  store: SpatialDataStore,
  elements?: SpatialDataElementNames,
): Promise<SpatialDataSidecars> => {
  let perStore = cache.get(store);
  if (!perStore) {
    perStore = new Map();
    cache.set(store, perStore);
  }
  const key = JSON.stringify(elements ?? {});
  let p = perStore.get(key);
  if (!p) {
    // Either sidecar failing only sends that layer back to its parquet reader.
    const orNull = <T>(what: string, q: Promise<T | null>) =>
      q.catch((err) => {
        console.warn(`SpatialData: ignoring the ${what} sidecar:`, err);
        return null;
      });
    p = Promise.all([
      orNull('shapes.zarr', resolveCells(store, elements)),
      orNull('points.zarr', resolveTranscripts(store, elements)),
    ]).then(([cells, transcripts]) => ({ cells, transcripts }));
    perStore.set(key, p);
  }
  return p;
};
