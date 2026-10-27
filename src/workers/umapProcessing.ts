// Per-point work for the UMAP pane, kept free of worker/DOM globals so it is
// unit-testable. Points are cells, in obs order.

import { valueToViridis } from '../utils/functions';

export const POINT_ALPHA = 200;

// Packed RGB (3 bytes per cell) -> RGBA (4 bytes per point). Cells past the end
// of `rgb` fall back to grey.
export const colorsFromPacked = (rgb: Uint8Array, nPoints: number): Uint8Array => {
  const out = new Uint8Array(nPoints * 4);
  for (let i = 0; i < nPoints; i++) {
    const o = i * 3;
    const ok = o + 2 < rgb.length;
    out[i * 4] = ok ? rgb[o] : 128;
    out[i * 4 + 1] = ok ? rgb[o + 1] : 128;
    out[i * 4 + 2] = ok ? rgb[o + 2] : 128;
    out[i * 4 + 3] = POINT_ALPHA;
  }
  return out;
};

// Expression values -> viridis RGBA over [min, max], one point per value.
export const colorsFromExpression = (
  values: Float32Array,
  range: [number, number],
  nPoints: number,
): Uint8Array => {
  const out = new Uint8Array(nPoints * 4);
  const [min, max] = range;
  for (let i = 0; i < nPoints; i++) {
    const [r, g, b] = i < values.length ? valueToViridis(values[i], min, max) : [128, 128, 128];
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = POINT_ALPHA;
  }
  return out;
};

// `codes` maps a category index to the cells in it; `colorByCat[cat]` is its
// RGBA, alpha 0 for a hidden category. Cells in no category stay transparent
// (they are hidden in the tissue too). `categoryOf` is the per-point category
// for the hover tooltip, -1 where nothing is drawn.
export const colorsFromCategories = (
  codes: Record<number, ArrayLike<number>>,
  colorByCat: Record<number, [number, number, number, number]>,
  nPoints: number,
): { colors: Uint8Array; categoryOf: Int32Array } => {
  const colors = new Uint8Array(nPoints * 4);
  const categoryOf = new Int32Array(nPoints).fill(-1);
  for (const key in codes) {
    const cat = Number(key);
    const color = colorByCat[cat];
    if (!color) continue;
    const members = codes[cat];
    const visible = color[3] > 0;
    for (let j = 0; j < members.length; j++) {
      const cell = members[j];
      if (cell >= nPoints) continue;
      colors[cell * 4] = color[0];
      colors[cell * 4 + 1] = color[1];
      colors[cell * 4 + 2] = color[2];
      colors[cell * 4 + 3] = color[3];
      if (visible) categoryOf[cell] = cat;
    }
  }
  return { colors, categoryOf };
};
