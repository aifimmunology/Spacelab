// Fetch a GeoJSON cell segmentation and convert it with loaders.gl's
// geojsonToBinary, so GeoJsonLayer gets flat typed arrays (and precomputed
// triangles) instead of 100k+ feature objects. The features stay cached here so
// the zoomed-in view can be rebuilt as a binary of just the polygons in view.
// Every binary is transferred, not cloned.
//
// Protocol (coordinates are the GeoJSON's own, before the layer's modelMatrix)
//   LOAD { url }
//     -> LOADED { binary, nPolygons, meanExtent, ms }   all polygons
//   VIEW { bounds: [minX, minY, maxX, maxY], requestId }
//     -> VIEW { binary, cellIndex, nPolygons, requestId, ms }
//        polygons whose bbox center is inside bounds; cellIndex maps each one
//        (the binary's featureIds) back to its index in the whole file
//   any failure -> ERROR { message }

import { geojsonToBinary } from '@loaders.gl/gis';

const ctx: Worker = self as any;

let features: any[] = [];
let centerX = new Float32Array();
let centerY = new Float32Array();

const collectBuffers = (obj: unknown, out: Set<ArrayBuffer>) => {
  if (ArrayBuffer.isView(obj)) out.add(obj.buffer as ArrayBuffer);
  else if (obj && typeof obj === 'object') {
    for (const v of Object.values(obj)) collectBuffers(v, out);
  }
};

const postBinary = (msg: Record<string, unknown>, binary: unknown) => {
  const buffers = new Set<ArrayBuffer>();
  collectBuffers(binary, buffers);
  ctx.postMessage({ ...msg, binary }, [...buffers]);
};

ctx.onmessage = async (e: MessageEvent) => {
  const msg = e.data;
  try {
    const t0 = performance.now();
    if (msg.type === 'LOAD') {
      const res = await fetch(msg.url);
      if (!res.ok) throw new Error(`${res.status} fetching ${msg.url}`);
      const json = await res.json();
      // Accepts a FeatureCollection, or a (possibly untyped) bag of geometries.
      features =
        json.features ??
        (json.geometries ?? []).map((geometry: unknown) => ({
          type: 'Feature',
          geometry,
          properties: {},
        }));

      centerX = new Float32Array(features.length);
      centerY = new Float32Array(features.length);
      let extentSum = 0;
      features.forEach((f, i) => {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const [x, y] of f.geometry?.coordinates?.[0] ?? []) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
        centerX[i] = (minX + maxX) / 2;
        centerY[i] = (minY + maxY) / 2;
        if (Number.isFinite(minX)) extentSum += Math.max(maxX - minX, maxY - minY);
      });

      postBinary(
        {
          type: 'LOADED',
          nPolygons: features.length,
          meanExtent: features.length ? extentSum / features.length : 0,
          ms: performance.now() - t0,
        },
        geojsonToBinary(features),
      );
      return;
    }

    if (msg.type === 'VIEW') {
      const [minX, minY, maxX, maxY] = msg.bounds;
      const inView = [];
      const indices = [];
      for (let i = 0; i < features.length; i++) {
        const x = centerX[i];
        const y = centerY[i];
        if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
          inView.push(features[i]);
          indices.push(i);
        }
      }
      const cellIndex = Uint32Array.from(indices);
      const binary = geojsonToBinary(inView);
      const buffers = new Set<ArrayBuffer>([cellIndex.buffer]);
      collectBuffers(binary, buffers);
      ctx.postMessage(
        {
          type: 'VIEW',
          binary,
          cellIndex,
          nPolygons: inView.length,
          requestId: msg.requestId,
          ms: performance.now() - t0,
        },
        [...buffers],
      );
    }
  } catch (err) {
    ctx.postMessage({ type: 'ERROR', message: err instanceof Error ? err.message : String(err) });
  }
};
