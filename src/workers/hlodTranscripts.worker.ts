// Whole-gene reads from a Hilbert LOD store, for the modes that aggregate
// rather than draw points. The viewport-driven point path (hlod/scheduler)
// runs on the main thread; these read and transform up to a whole gene, so
// they stay off it.
//
// Protocol
//   OPEN    { url, root, toWorld }
//   PREFIX  { requestId, gene, maxPoints }
//           -> PREFIX_DONE { requestId, gene, positions, total }   world space
//           The largest run of whole levels within maxPoints (level 0 at least):
//           a uniform random subsample, read as one contiguous slice.
//   DENSITY { requestId, gene, gridSize, capMax, targetMax }
//           -> DENSITY_DONE { requestId, gene, polygons, counts }
//           Every point of the gene binned on a grid over the store's extent,
//           which all genes share, so Paired mode can walk two in lockstep.
//   REGION  { requestId, gene, box }   box: [minX, minY, maxX, maxY] in world space
//           -> REGION_DONE { requestId, gene, positions }   world space
//           Every point of the gene inside the box, from every level, reading only
//           the index cells the box overlaps (the lasso's counts and heatmap).
//   any failure -> ERROR { requestId, payload }

import { blendedHeatmapFromCounts, binPoints, densityGrid } from '../spatialdata/densityGrid';
import { readRegion } from '../hlod/region';
import { HlodStore } from '../hlod/store';
import { type Affine2D, transformFlatInPlace } from '../utils/affine';
import { unitScale } from '../spatialdata/transforms';

const ctx: Worker = self as any;

let opened: Promise<{ store: HlodStore; toWorld: Affine2D }> | null = null;

const prefixEnd = (store: HlodStore, gene: number, maxPoints: number): number => {
  const levels = store.levelOffsets[gene];
  let end = levels[1];
  for (let d = 1; d <= store.Dmax; d++) {
    if (levels[d + 1] - levels[0] > maxPoints) break;
    end = levels[d + 1];
  }
  return end;
};

ctx.onmessage = async (e: MessageEvent) => {
  const msg = e.data || {};
  try {
    if (msg.type === 'OPEN') {
      opened = HlodStore.open(msg.url, msg.root).then((store) => ({
        store,
        toWorld: msg.toWorld,
      }));
      opened.catch(() => {}); // surfaced by the first request that awaits it
      return;
    }
    if (!opened) return;
    const { store, toWorld } = await opened;
    const [start, end] = store.geneRows(msg.gene);

    if (msg.type === 'PREFIX') {
      const positions = await store.readCoords(start, prefixEnd(store, msg.gene, msg.maxPoints));
      transformFlatInPlace(positions, toWorld);
      ctx.postMessage(
        {
          type: 'PREFIX_DONE',
          requestId: msg.requestId,
          gene: msg.gene,
          positions,
          total: end - start,
        },
        [positions.buffer],
      );
      return;
    }

    if (msg.type === 'REGION') {
      const positions = await readRegion(store, msg.gene, msg.box, toWorld);
      ctx.postMessage(
        { type: 'REGION_DONE', requestId: msg.requestId, gene: msg.gene, positions },
        [positions.buffer],
      );
      return;
    }

    if (msg.type === 'DENSITY') {
      const positions = await store.readCoords(start, end);
      transformFlatInPlace(positions, toWorld);
      const { x0, y0, size } = store.extent;
      const corners = [
        [x0, y0],
        [x0 + size, y0],
        [x0, y0 + size],
        [x0 + size, y0 + size],
      ].map(([x, y]) => [
        toWorld.a * x + toWorld.b * y + toWorld.tx,
        toWorld.c * x + toWorld.d * y + toWorld.ty,
      ]);
      const width = Math.max(...corners.map((c) => c[0]));
      const height = Math.max(...corners.map((c) => c[1]));
      const grid = densityGrid(width, height, msg.gridSize, unitScale(toWorld));
      const { polygons, counts } = blendedHeatmapFromCounts(
        binPoints(positions, grid),
        grid,
        msg.capMax,
        msg.targetMax,
      );
      ctx.postMessage(
        { type: 'DENSITY_DONE', requestId: msg.requestId, gene: msg.gene, polygons, counts },
        [polygons.buffer, counts.buffer],
      );
    }
  } catch (err) {
    console.error(err);
    ctx.postMessage({
      type: 'ERROR',
      requestId: msg.requestId,
      payload: err instanceof Error ? err.message : 'Failed to read the transcript store',
    });
  }
};
