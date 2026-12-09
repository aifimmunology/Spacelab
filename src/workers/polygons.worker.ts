// Web worker that turns the flat polygon-vertex array into deck.gl binary
// attributes (positions + startIndices), downsampling vertices per polygon.
// The processing itself lives in polygonsProcessing.ts (unit-tested); this file
// is only the worker messaging shell plus the per-dataset caches.
//
// Protocol (`uuid` is the caller's geometry key: a tissue plus its segmentation)
//   ACTIVATE   { uuid }
//              → makes an already-cached geometry the active one and replies
//                INIT_DONE, or replies NOT_CACHED so the caller downloads it
//   INIT       { uuid, polygonCoords, polygonOffset }
//              → caches geometry, derives centers + grid, makes it active,
//                replies INIT_DONE { nCells, cellSizeWorld, polygonOffset }
//   SET_GROUPS { uuid, slot, groups }   groups: Record<key, cellIndices[]> | 'all'
//              → caches the cell→group mapping for that slot
//   BUILD      { uuid, slot, requestId, resolutionLevel, viewBounds, triangulate, points }
//              → replies SUCCESS { slot, requestId, payload }
//                viewBounds null = no culling (render every cell)
//                triangulate: each group also carries triangle `indices`
//                points: each group is one center per cell (resolution ignored)
//   SELECT     { uuid, requestId, ring }   ring: flat world-space [x, y, ...] lasso
//              → replies SELECT_DONE { requestId, payload } with the ascending
//                indices of drawn cells (in a 'groups' group) whose center is
//                inside (transferred), or a null payload when `uuid` is no longer
//                the active geometry. Waits for the 'groups' slot if it is not set
//                yet, so a lasso never counts cells before it knows which are drawn.
//   SELECT_PATH { uuid, requestId, path, halfWidth }   path: flat world-space line
//              → replies SELECT_DONE { requestId, payload } with { indices, distances }
//                of the drawn cells within halfWidth of the path (both transferred),
//                for an expression gradient; null payload and waiting as for SELECT.

import {
  initGeometry,
  buildCellGroup,
  buildBinary,
  evictGeometries,
  selectCellsInRing,
  selectCellsAlongPath,
  type GeomCache,
  type GroupsCache,
} from './polygonsProcessing';

const ctx: Worker = self as any;

type Slot = 'groups' | 'base';

// Geometries kept after their tissue/segmentation is switched away from, so
// switching back skips the vertex download (~70 MB at 240k cells, ~200 MB at
// 1M). Least recently used are dropped past this budget; the active one never is.
const GEOMETRY_CACHE_BYTES = 512 * 1024 * 1024;
const geoms = new Map<string, GeomCache>();

let geom: GeomCache | null = null;
const groupsBySlot: Partial<Record<Slot, GroupsCache>> = {};
// Answers deferred until the 'groups' slot lands; each re-reads `geom` when run.
let waitingSelects: (() => void)[] = [];

const answerSelect = (uuid: string, requestId: number, ring: number[]) => {
  const hits =
    geom && geom.uuid === uuid ? selectCellsInRing(geom, ring, groupsBySlot.groups) : null;
  ctx.postMessage(
    { type: 'SELECT_DONE', uuid, requestId, payload: hits },
    hits ? { transfer: [hits.buffer] } : undefined,
  );
};

const answerSelectPath = (uuid: string, requestId: number, path: number[], halfWidth: number) => {
  const hits =
    geom && geom.uuid === uuid
      ? selectCellsAlongPath(geom, path, halfWidth, groupsBySlot.groups)
      : null;
  ctx.postMessage(
    { type: 'SELECT_DONE', uuid, requestId, payload: hits },
    hits ? { transfer: [hits.indices.buffer, hits.distances.buffer] } : undefined,
  );
};

const flushWaitingSelects = () => {
  const waiting = waitingSelects;
  waitingSelects = [];
  for (const answer of waiting) answer();
};

// Makes `g` the active geometry (most recently used). Groups are cell indices
// into one specific geometry, so the caller re-sends them after every switch.
const activate = (uuid: string, g: GeomCache) => {
  // Lassos waiting on the old geometry's groups get the null "geometry changed" reply.
  geom = null;
  flushWaitingSelects();
  geoms.delete(uuid);
  geoms.set(uuid, g);
  geom = g;
  delete groupsBySlot.groups;
  delete groupsBySlot.base;
  ctx.postMessage({
    type: 'INIT_DONE',
    uuid,
    payload: { nCells: g.nCells, cellSizeWorld: g.cellSizeWorld, polygonOffset: g.polygonOffset },
  });
};

ctx.onmessage = (e: MessageEvent) => {
  const msg = e.data || {};
  const { type, uuid } = msg;

  try {
    if (type === 'ACTIVATE') {
      const cached = geoms.get(uuid);
      if (cached) activate(uuid, cached);
      else ctx.postMessage({ type: 'NOT_CACHED', uuid });
      return;
    }

    if (type === 'INIT') {
      activate(uuid, initGeometry(uuid, msg.polygonCoords, msg.polygonOffset));
      evictGeometries(geoms, uuid, GEOMETRY_CACHE_BYTES);
      return;
    }

    if (type === 'SELECT' || type === 'SELECT_PATH') {
      const answer =
        type === 'SELECT'
          ? () => answerSelect(uuid, msg.requestId, msg.ring)
          : () => answerSelectPath(uuid, msg.requestId, msg.path, msg.halfWidth);
      if (geom && geom.uuid === uuid && !groupsBySlot.groups) waitingSelects.push(answer);
      else answer();
      return;
    }

    if (!geom || geom.uuid !== uuid) return; // stale message for a swapped dataset

    if (type === 'SET_GROUPS') {
      const slot = msg.slot as Slot;
      groupsBySlot[slot] = buildCellGroup(msg.groups, geom.nCells);
      if (slot === 'groups') flushWaitingSelects();
      return;
    }

    if (type === 'BUILD') {
      const slot = msg.slot as Slot;
      const groups = groupsBySlot[slot];
      if (!groups) return; // SET_GROUPS hasn't landed for this slot yet
      const { result, transferList } = buildBinary(
        geom,
        groups,
        msg.resolutionLevel,
        msg.viewBounds ?? null,
        !!msg.triangulate,
        !!msg.points,
      );
      ctx.postMessage(
        { type: 'SUCCESS', uuid, slot, requestId: msg.requestId, payload: result },
        { transfer: transferList },
      );
    }
  } catch (err) {
    console.error(err);
    ctx.postMessage({
      type: 'ERROR',
      uuid,
      slot: msg.slot,
      requestId: msg.requestId,
      payload: 'Failed to process polygons',
    });
  }
};
