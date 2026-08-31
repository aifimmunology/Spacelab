// Web worker that turns the flat polygon-vertex array into deck.gl binary
// attributes (positions + startIndices), downsampling vertices per polygon.
// The processing itself lives in polygonsProcessing.ts (unit-tested); this file
// is only the worker messaging shell plus the per-dataset caches.
//
// Protocol
//   INIT       { uuid, polygonCoords, polygonOffset }
//              → caches geometry, derives centers + grid,
//                replies INIT_DONE { nCells, cellSizeWorld }
//   SET_GROUPS { uuid, slot, groups }   groups: Record<key, cellIndices[]> | 'all'
//              → caches the cell→group mapping for that slot
//   BUILD      { uuid, slot, requestId, resolutionLevel, viewBounds }
//              → replies SUCCESS { slot, requestId, payload }
//                viewBounds null = no culling (render every cell)

import {
  initGeometry,
  buildCellGroup,
  buildBinary,
  type GeomCache,
  type GroupsCache,
} from './polygonsProcessing';

const ctx: Worker = self as any;

type Slot = 'groups' | 'base';

let geom: GeomCache | null = null;
const groupsBySlot: Partial<Record<Slot, GroupsCache>> = {};

ctx.onmessage = (e: MessageEvent) => {
  const msg = e.data || {};
  const { type, uuid } = msg;

  try {
    if (type === 'INIT') {
      geom = initGeometry(uuid, msg.polygonCoords, msg.polygonOffset);
      delete groupsBySlot.groups;
      delete groupsBySlot.base;
      ctx.postMessage({
        type: 'INIT_DONE',
        uuid,
        payload: { nCells: geom.nCells, cellSizeWorld: geom.cellSizeWorld },
      });
      return;
    }

    if (!geom || geom.uuid !== uuid) return; // stale message for a swapped dataset

    if (type === 'SET_GROUPS') {
      const slot = msg.slot as Slot;
      groupsBySlot[slot] = buildCellGroup(msg.groups, geom.nCells);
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
