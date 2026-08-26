// Web worker to process polygon geometry
// Exact logic replication of deckLayers.tsx for vertex downsampling
// The processing itself lives in polygonsProcessing.ts (unit-tested); this file
// is only the worker messaging shell.

import { processPolygons } from './polygonsProcessing';

export {};

const ctx: Worker = self as any;

ctx.onmessage = (e: MessageEvent) => {
  try {
    const { result, transferList } = processPolygons(e.data);
    ctx.postMessage({ type: 'SUCCESS', payload: result }, { transfer: transferList });
  } catch (err) {
    console.error(err);
    ctx.postMessage({ type: 'ERROR', payload: 'Failed to process polygons' });
  }
};
