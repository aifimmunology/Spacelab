// SpatialData / OME-NGFF coordinateTransformations reduced to the 2-D affine
// the viewer needs. Every element (image, shapes, points) declares how its own
// coordinates map into one or more named coordinate systems; the viewer's world
// space is the tissue image's level-0 pixel grid, so an element's vertices go
//   element -> shared coordinate system -> (inverse of image's) -> image pixels.
// For spatialdata_io's Xenium reader that composite is a uniform scale of
// 4.70588 px/µm — the app's omeTiffScaleFactor — but it is read from the store
// rather than assumed.

// x' = a*x + b*y + tx,  y' = c*x + d*y + ty
export interface Affine2D {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
}

export const IDENTITY: Affine2D = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

// outer ∘ inner: apply `inner` first.
export const compose = (outer: Affine2D, inner: Affine2D): Affine2D => ({
  a: outer.a * inner.a + outer.b * inner.c,
  b: outer.a * inner.b + outer.b * inner.d,
  c: outer.c * inner.a + outer.d * inner.c,
  d: outer.c * inner.b + outer.d * inner.d,
  tx: outer.a * inner.tx + outer.b * inner.ty + outer.tx,
  ty: outer.c * inner.tx + outer.d * inner.ty + outer.ty,
});

export const invert = (t: Affine2D): Affine2D => {
  const det = t.a * t.d - t.b * t.c;
  if (!Number.isFinite(det) || det === 0) throw new Error('Coordinate transform is not invertible');
  const a = t.d / det;
  const b = -t.b / det;
  const c = -t.c / det;
  const d = t.a / det;
  return { a, b, c, d, tx: -(a * t.tx + b * t.ty), ty: -(c * t.tx + d * t.ty) };
};

// Output units per input unit, averaged over both axes. For element -> pixel
// transforms this is px/µm, which is what sizes the scale bar and the density grid.
export const unitScale = (t: Affine2D): number => Math.sqrt(Math.abs(t.a * t.d - t.b * t.c));

export const isAxisAligned = (t: Affine2D): boolean => t.b === 0 && t.c === 0;

interface NamedAxes {
  name?: string;
  axes?: { name: string }[];
}

export interface Transformation {
  type: string;
  scale?: number[];
  translation?: number[];
  affine?: number[][];
  transformations?: Transformation[];
  input?: NamedAxes | string;
  output?: NamedAxes | string;
}

const axisNames = (sys: NamedAxes | string | undefined, fallback: string[]): string[] =>
  typeof sys === 'object' && Array.isArray(sys.axes) ? sys.axes.map((a) => a.name) : fallback;

const systemName = (sys: NamedAxes | string | undefined): string | undefined =>
  typeof sys === 'string' ? sys : sys?.name;

const axisIndex = (axes: string[], name: string): number => {
  const i = axes.indexOf(name);
  if (i === -1) throw new Error(`Transform has no '${name}' axis (axes: ${axes.join(', ')})`);
  return i;
};

// One transformation (recursing into sequences) as a 2-D affine over x/y.
// `axes` is the input axis order when the transformation doesn't declare its
// own, e.g. ['x','y'] for shapes or ['c','y','x'] for an image.
export const toAffine2D = (t: Transformation, axes: string[]): Affine2D => {
  const inAxes = axisNames(t.input, axes);
  switch (t.type) {
    case 'identity':
      return IDENTITY;
    case 'scale': {
      const s = t.scale ?? [];
      return { ...IDENTITY, a: s[axisIndex(inAxes, 'x')], d: s[axisIndex(inAxes, 'y')] };
    }
    case 'translation': {
      const v = t.translation ?? [];
      return { ...IDENTITY, tx: v[axisIndex(inAxes, 'x')], ty: v[axisIndex(inAxes, 'y')] };
    }
    case 'affine': {
      // Rows follow the output axes, columns the input axes plus a trailing
      // translation column; an optional homogeneous last row is ignored.
      const m = t.affine ?? [];
      const outAxes = axisNames(t.output, inAxes);
      const rx = m[axisIndex(outAxes, 'x')];
      const ry = m[axisIndex(outAxes, 'y')];
      const cx = axisIndex(inAxes, 'x');
      const cy = axisIndex(inAxes, 'y');
      const tc = inAxes.length;
      return { a: rx[cx], b: rx[cy], tx: rx[tc], c: ry[cx], d: ry[cy], ty: ry[tc] };
    }
    case 'sequence': {
      let acc = IDENTITY;
      let seqAxes = inAxes;
      for (const step of t.transformations ?? []) {
        acc = compose(toAffine2D(step, seqAxes), acc);
        seqAxes = axisNames(step.output, seqAxes);
      }
      return acc;
    }
    default:
      throw new Error(`Unsupported coordinate transformation type '${t.type}'`);
  }
};

const assertFinite = (t: Affine2D): Affine2D => {
  if (!Object.values(t).every(Number.isFinite)) {
    throw new Error('Coordinate transform has non-finite or missing values');
  }
  return t;
};

// Names of the coordinate systems a list of transformations maps into.
export const targetSystems = (transforms: Transformation[] | undefined): string[] =>
  (transforms ?? []).map((t) => systemName(t.output)).filter((n): n is string => !!n);

// The element -> `system` transform, or null when the element isn't placed in it.
export const transformTo = (
  transforms: Transformation[] | undefined,
  system: string,
  axes: string[],
): Affine2D | null => {
  const t = (transforms ?? []).find((x) => systemName(x.output) === system);
  return t ? assertFinite(toAffine2D(t, axes)) : null;
};

// Picks the coordinate system shared by the image and an element: 'global' when
// both have it (spatialdata's default), else the first one they share.
export const sharedSystem = (
  imageTransforms: Transformation[] | undefined,
  elementTransforms: Transformation[] | undefined,
): string | null => {
  const img = targetSystems(imageTransforms);
  const el = new Set(targetSystems(elementTransforms));
  if (img.includes('global') && el.has('global')) return 'global';
  return img.find((s) => el.has(s)) ?? null;
};

// element coordinates -> image level-0 pixel coordinates. `imageLevel0` is the
// multiscale's first dataset transform (level-0 pixels -> image intrinsic
// space), applied before the image's own coordinate-system transform.
export const elementToImagePixels = (
  imageTransforms: Transformation[] | undefined,
  imageAxes: string[],
  elementTransforms: Transformation[] | undefined,
  elementAxes: string[],
  imageLevel0: Affine2D = IDENTITY,
): Affine2D => {
  const system = sharedSystem(imageTransforms, elementTransforms);
  if (!system) throw new Error('Element and image share no coordinate system');
  const imageToSystem = compose(transformTo(imageTransforms, system, imageAxes)!, imageLevel0);
  const elementToSystem = transformTo(elementTransforms, system, elementAxes)!;
  return compose(invert(imageToSystem), elementToSystem);
};
