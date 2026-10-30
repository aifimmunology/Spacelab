// Prep-time sidecars written by data/prep_spatialdata.py next to a store's own
// files, in the allen format's layouts so the allen readers can serve them:
//   shapes/<shapes>/shapes.zarr   zarr v3: polygon_vertices + polygon_offset attr
//   points/<points>/points.zarr   a Hilbert LOD store (src/hlod), or, from older
//                                 prep runs, like transcripts/ (positions, q_scores, density)
//   images/thumbnail.png          the landing-page card
// Coordinates stay in each element's units; `toWorld` is the element's
// SpatialData transform to image pixels. A store without sidecars still loads
// from its parquet files, just slower.

import type { SpatialDataElementNames, ZarrGroupSource } from '../config/types';
import { HLOD_TRANSCRIPTS_ENABLED } from '../config/constants';
import { probeHlodStore } from '../hlod/store';
import { resolveCellsLayout } from './cells';
import { elementToWorld, fetchGroupAttrs, pickElement, type SpatialDataStore } from './store';

export const SPATIALDATA_THUMBNAIL_PATH = 'images/thumbnail.png';

export interface HlodSource extends ZarrGroupSource {
  numberRnas: number;
  root: any; // the store's root zarr.json, consolidated metadata included
}

export interface SpatialDataSidecars {
  cells: ZarrGroupSource | null;
  transcripts: (ZarrGroupSource & { numberRnas: number }) | null; // the allen-layout sidecar
  hlod: HlodSource | null;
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
  const attrs = await fetchGroupAttrs(url);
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
): Promise<Pick<SpatialDataSidecars, 'transcripts' | 'hlod'>> => {
  const none = { transcripts: null, hlod: null };
  const points = pickElement(store, 'points', elements?.points);
  const image = pickElement(store, 'images', elements?.image);
  if (!points || !image) return none;
  const path = `points/${points}`;
  const url = `${store.url}/${path}/points.zarr`;
  const root = await probeHlodStore(url).catch(() => null);
  if (root) {
    if (!HLOD_TRANSCRIPTS_ENABLED) return none;
    return {
      transcripts: null,
      hlod: {
        url,
        root,
        toWorld: await elementToWorld(store, image, path),
        numberRnas: Number(root.attributes.source?.rows) || 0,
      },
    };
  }
  const attrs = await zattrs(url);
  if (!attrs) return none;
  return {
    transcripts: {
      url,
      toWorld: await elementToWorld(store, image, path),
      numberRnas: Number(attrs.number_rnas) || 0,
    },
    hlod: null,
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
    ]).then(([cells, points]) => ({
      cells,
      transcripts: points?.transcripts ?? null,
      hlod: points?.hlod ?? null,
    }));
    perStore.set(key, p);
  }
  return p;
};
