// Web worker for the UMAP pane: reads the embedding and builds per-point colors
// so neither touches the main thread (~1M cells).
//
// Protocol
//   LOAD            { requestId, url }  → LOADED { requestId, coordinates } (transferred)
//                                         or LOAD_ERROR { requestId, message }
//                   url is the X_umap array, float32 [n_cells, 2]
//   SET_CODES       { codes, nPoints }  → caches category → cell indices; sent once per
//                   annotation so recolors only post the small color table below
//   COLORS_CATEGORICAL { requestId, colorByCat } → COLORS { requestId, colors, categoryOf }
//   COLORS_PACKED   { requestId, rgb, nPoints }  → COLORS { requestId, colors, categoryOf: null }
//   COLORS_EXPRESSION { requestId, values, range, nPoints } → COLORS, colormapped here

import * as zarr from 'zarrita';
import { colorsFromCategories, colorsFromExpression, colorsFromPacked } from './umapProcessing';

const ctx: Worker = self as any;

let codes: Record<number, ArrayLike<number>> = {};
let nPoints = 0;

ctx.onmessage = async (e: MessageEvent) => {
  const msg = e.data;
  switch (msg.type) {
    case 'LOAD': {
      try {
        const arr = await zarr.open(new zarr.FetchStore(msg.url), { kind: 'array' });
        const chunk = await zarr.get(arr);
        const data = chunk.data as ArrayLike<number>;
        // float32 arrays already decode to a Float32Array; only copy when it is a view.
        const coordinates =
          data instanceof Float32Array &&
          data.byteOffset === 0 &&
          data.byteLength === data.buffer.byteLength
            ? data
            : Float32Array.from(data);
        ctx.postMessage({ type: 'LOADED', requestId: msg.requestId, coordinates }, [
          coordinates.buffer,
        ]);
      } catch (err) {
        ctx.postMessage({
          type: 'LOAD_ERROR',
          requestId: msg.requestId,
          message: err instanceof Error ? err.message : String(err),
        });
      }
      break;
    }
    case 'SET_CODES': {
      codes = msg.codes;
      nPoints = msg.nPoints;
      break;
    }
    case 'COLORS_CATEGORICAL': {
      const { colors, categoryOf } = colorsFromCategories(codes, msg.colorByCat, nPoints);
      ctx.postMessage({ type: 'COLORS', requestId: msg.requestId, colors, categoryOf }, [
        colors.buffer,
        categoryOf.buffer,
      ]);
      break;
    }
    case 'COLORS_PACKED': {
      const colors = colorsFromPacked(msg.rgb, msg.nPoints);
      ctx.postMessage({ type: 'COLORS', requestId: msg.requestId, colors, categoryOf: null }, [
        colors.buffer,
      ]);
      break;
    }
    case 'COLORS_EXPRESSION': {
      const colors = colorsFromExpression(msg.values, msg.range, msg.nPoints);
      ctx.postMessage({ type: 'COLORS', requestId: msg.requestId, colors, categoryOf: null }, [
        colors.buffer,
      ]);
      break;
    }
  }
};
