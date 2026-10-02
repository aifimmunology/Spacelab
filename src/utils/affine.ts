// 2-D affine from a data source's coordinates (µm for Xenium) to world space,
// the tissue image's level-0 pixel grid. The allen format is always a uniform
// scale by omeTiffScaleFactor; a SpatialData element's comes from the store.

// x' = a*x + b*y + tx,  y' = c*x + d*y + ty
export interface Affine2D {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
}

export const scaleAffine = (s: number): Affine2D => ({ a: s, b: 0, c: 0, d: s, tx: 0, ty: 0 });

// Flat [x0, y0, x1, y1, …] in place. For a pure scale this is exactly x * s,
// so output matches the old scale-only loops bit for bit.
export const transformFlatInPlace = (flat: Float32Array, t: Affine2D): void => {
  const { a, b, c, d, tx, ty } = t;
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const x = flat[i];
    const y = flat[i + 1];
    flat[i] = a * x + b * y + tx;
    flat[i + 1] = c * x + d * y + ty;
  }
};
