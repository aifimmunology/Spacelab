// Discovers what a SpatialData store holds and where. Everything the loaders
// need up front — element names, their attrs, coordinate transforms, table
// shape — is in the root's consolidated metadata, so opening a store is one
// request. Directory listing isn't available over HTTP, which is why the
// consolidated metadata (written by spatialdata by default) is required
// unless the manifest names every element explicitly.

import type { SpatialDataElementNames } from '../config/types';
import {
  type Affine2D,
  type Transformation,
  IDENTITY,
  compose,
  elementToImagePixels,
  toAffine2D,
} from './transforms';

export type ElementKind = 'images' | 'labels' | 'shapes' | 'points' | 'tables';
const ELEMENT_KINDS: ElementKind[] = ['images', 'labels', 'shapes', 'points', 'tables'];

export interface NodeMeta {
  node_type: 'group' | 'array';
  attributes: Record<string, any>;
  shape?: number[];
  data_type?: string;
}

export interface SpatialDataStore {
  url: string; // no trailing slash
  zarrFormat: 2 | 3;
  rootAttrs: Record<string, any>;
  nodes: Map<string, NodeMeta>; // path (no leading slash) -> metadata
  elements: Record<ElementKind, string[]>;
}

export const fetchJson = async (url: string): Promise<any | null> => {
  const res = await fetch(url);
  if (res.status === 404 || res.status === 403) return null;
  if (!res.ok) throw new Error(`${url} returned ${res.status}`);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return null; // SPA fallback HTML for a missing file
  }
};

// A zarr v3 group's attributes (its zarr.json `attributes`), or null when the
// group is absent or isn't v3 — e.g. a shapes.zarr sidecar prepped as zarr v2.
export const fetchGroupAttrs = async (url: string): Promise<Record<string, any> | null> => {
  const meta = await fetchJson(`${url}/zarr.json`);
  return meta?.zarr_format === 3 && meta.node_type === 'group' ? (meta.attributes ?? {}) : null;
};

// zarr v2 consolidated metadata keys look like "shapes/x/.zattrs"; fold the
// .zgroup/.zarray/.zattrs triplets into the v3-shaped NodeMeta.
const nodesFromV2 = (metadata: Record<string, any>): Map<string, NodeMeta> => {
  const nodes = new Map<string, NodeMeta>();
  const get = (path: string): NodeMeta => {
    let n = nodes.get(path);
    if (!n) {
      n = { node_type: 'group', attributes: {} };
      nodes.set(path, n);
    }
    return n;
  };
  for (const [key, value] of Object.entries(metadata)) {
    const slash = key.lastIndexOf('/');
    const path = slash === -1 ? '' : key.slice(0, slash);
    const file = key.slice(slash + 1);
    if (file === '.zattrs') get(path).attributes = value ?? {};
    else if (file === '.zarray') {
      const n = get(path);
      n.node_type = 'array';
      n.shape = value?.shape;
      n.data_type = value?.dtype;
    } else if (file === '.zgroup') get(path);
  }
  return nodes;
};

const listElements = (nodes: Map<string, NodeMeta>, hint?: SpatialDataElementNames) => {
  const elements = Object.fromEntries(ELEMENT_KINDS.map((k) => [k, [] as string[]])) as Record<
    ElementKind,
    string[]
  >;
  for (const path of nodes.keys()) {
    const [kind, name, ...rest] = path.split('/');
    if (rest.length === 0 && name && (ELEMENT_KINDS as string[]).includes(kind)) {
      elements[kind as ElementKind].push(name);
    }
  }
  // Without consolidated metadata the manifest's names are the only listing.
  const hinted: [ElementKind, string | undefined][] = [
    ['images', hint?.image],
    ['shapes', hint?.shapes],
    ['points', hint?.points],
    ['tables', hint?.table],
  ];
  for (const [kind, name] of hinted) {
    if (name && !elements[kind].includes(name)) elements[kind].push(name);
  }
  for (const kind of ELEMENT_KINDS) elements[kind].sort();
  return elements;
};

const loadStore = async (
  url: string,
  hint?: SpatialDataElementNames,
): Promise<SpatialDataStore> => {
  const v3 = await fetchJson(`${url}/zarr.json`);
  if (v3) {
    const consolidated = v3.consolidated_metadata?.metadata ?? {};
    const nodes = new Map<string, NodeMeta>(Object.entries(consolidated));
    return {
      url,
      zarrFormat: 3,
      rootAttrs: v3.attributes ?? {},
      nodes,
      elements: listElements(nodes, hint),
    };
  }
  const zmeta = await fetchJson(`${url}/.zmetadata`);
  const nodes = nodesFromV2(zmeta?.metadata ?? {});
  const rootAttrs = nodes.get('')?.attributes ?? (await fetchJson(`${url}/.zattrs`)) ?? {};
  if (!zmeta && !rootAttrs.spatialdata_attrs) {
    throw new Error(`No SpatialData store found at ${url}`);
  }
  return { url, zarrFormat: 2, rootAttrs, nodes, elements: listElements(nodes, hint) };
};

// A handful of open tissues' metadata is small, but it is still keyed by an
// unbounded input (every tissue visited), so the cache is capped.
const STORE_CACHE_LIMIT = 8;
const storeCache = new Map<string, Promise<SpatialDataStore>>();

export const spatialDataUrl = (rootUrl: string, uuid: string) => `${rootUrl}/${uuid}.zarr`;

export const openSpatialDataStore = (
  rootUrl: string,
  uuid: string,
  hint?: SpatialDataElementNames,
): Promise<SpatialDataStore> => {
  const url = spatialDataUrl(rootUrl, uuid);
  const key = `${url}|${JSON.stringify(hint ?? {})}`;
  let p = storeCache.get(key);
  if (p) {
    storeCache.delete(key); // re-insert: Map order doubles as LRU order
  } else {
    p = loadStore(url, hint);
    p.catch(() => storeCache.delete(key)); // don't cache a failure
  }
  storeCache.set(key, p);
  while (storeCache.size > STORE_CACHE_LIMIT) storeCache.delete(storeCache.keys().next().value!);
  return p;
};

// The element of `kind` to read: the manifest's choice, else the first in
// sorted order (e.g. cell_boundaries before nucleus_boundaries).
export const pickElement = (
  store: SpatialDataStore,
  kind: ElementKind,
  requested?: string,
): string | null => {
  const names = store.elements[kind];
  if (requested) return names.includes(requested) ? requested : null;
  return names[0] ?? null;
};

// Attrs of a node, from consolidated metadata or fetched on demand.
export const nodeAttrs = async (
  store: SpatialDataStore,
  path: string,
): Promise<Record<string, any>> => {
  const known = store.nodes.get(path);
  if (known) return known.attributes ?? {};
  const doc =
    store.zarrFormat === 3
      ? await fetchJson(`${store.url}/${path}/zarr.json`)
      : { attributes: await fetchJson(`${store.url}/${path}/.zattrs`) };
  const attributes = doc?.attributes ?? {};
  store.nodes.set(path, {
    node_type: doc?.node_type ?? 'group',
    attributes,
    shape: doc?.shape,
    data_type: doc?.data_type,
  });
  return attributes;
};

// NGFF 0.5 (zarr v3) nests the image metadata under `ome`; 0.4 has it top-level.
export const omeAttrs = (attrs: Record<string, any>) => attrs.ome ?? attrs;

const axisNames = (axes: unknown[] | undefined, fallback: string[]): string[] =>
  axes ? axes.map((a: any) => (typeof a === 'string' ? a : a.name)) : fallback;

// element coordinates -> image level-0 pixels (the viewer's world space).
export const elementToWorld = async (
  store: SpatialDataStore,
  imageName: string,
  elementPath: string,
): Promise<Affine2D> => {
  const [imgAttrs, elAttrs] = await Promise.all([
    nodeAttrs(store, `images/${imageName}`),
    nodeAttrs(store, elementPath),
  ]);
  const ms = omeAttrs(imgAttrs).multiscales?.[0] ?? {};
  const imgAxes = axisNames(ms.axes, ['c', 'y', 'x']);
  // Identity for spatialdata writers, but NGFF allows a scale on level 0.
  const level0 = (ms.datasets?.[0]?.coordinateTransformations ?? []).reduce(
    (acc: Affine2D, t: Transformation) => compose(toAffine2D(t, imgAxes), acc),
    IDENTITY,
  );
  return elementToImagePixels(
    ms.coordinateTransformations,
    imgAxes,
    elAttrs.coordinateTransformations,
    axisNames(elAttrs.axes, ['x', 'y']),
    level0,
  );
};

// --- Parquet file discovery ---

// A file's size, needed to read the parquet footer. HEAD is tried first, but
// some buckets' CORS policies allow only GET, so a 1-byte ranged GET (whose
// Content-Range carries the total) is the fallback. null = file absent.
export const fetchByteLength = async (url: string): Promise<number | null> => {
  try {
    const head = await fetch(url, { method: 'HEAD' });
    if (head.status === 404) return null;
    const len = Number(head.headers.get('Content-Length'));
    const html = (head.headers.get('Content-Type') ?? '').includes('html');
    if (head.ok && !html && len > 0) return len;
  } catch {
    // CORS-rejected HEAD: fall through to GET
  }
  const res = await fetch(url, { headers: { Range: 'bytes=0-0' } });
  if (!res.ok || (res.headers.get('Content-Type') ?? '').includes('html')) {
    await res.body?.cancel();
    return null;
  }
  const total = Number(res.headers.get('Content-Range')?.split('/')[1]);
  if (res.status === 206) {
    await res.body?.cancel();
    if (total > 0) return total;
    // A partial body without a readable Content-Range is a CORS policy that
    // doesn't expose the header — not a 1-byte file, which is what reading the
    // body's length would report.
    throw new Error(
      `${url}: the server answered a range request but its CORS policy hides ` +
        'Content-Range (allow HEAD, or add Content-Range to the exposed response headers)',
    );
  }
  // Ranges unsupported: the whole file came back.
  return (await res.arrayBuffer()).byteLength || null;
};

export interface ParquetFile {
  url: string;
  byteLength: number;
}

// A points/shapes `*.parquet` path is either one file or, when written by dask,
// a directory of part.<i>.parquet files. Parts are probed in order until one is
// missing, since the directory can't be listed over HTTP.
export const resolveParquetFiles = async (url: string): Promise<ParquetFile[]> => {
  const single = await fetchByteLength(url);
  if (single) return [{ url, byteLength: single }];

  const files: ParquetFile[] = [];
  const BATCH = 8;
  for (let start = 0; ; start += BATCH) {
    const urls = Array.from({ length: BATCH }, (_, i) => `${url}/part.${start + i}.parquet`);
    const sizes = await Promise.all(urls.map(fetchByteLength));
    for (let i = 0; i < BATCH; i++) {
      if (!sizes[i]) return files;
      files.push({ url: urls[i], byteLength: sizes[i]! });
    }
  }
};
