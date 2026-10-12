import { describe, it, expect } from 'vitest';
import {
  IDENTITY,
  compose,
  elementToImagePixels,
  invert,
  sharedSystem,
  toAffine2D,
  transformTo,
  unitScale,
  type Affine2D,
  type Transformation,
} from './transforms';

const apply = (t: Affine2D, x: number, y: number) => [
  t.a * x + t.b * y + t.tx,
  t.c * x + t.d * y + t.ty,
];

const xy = (name: string) => ({ name, axes: [{ name: 'x' }, { name: 'y' }] });

// What spatialdata_io's Xenium reader writes for shapes and points.
const XENIUM_SCALE = 4.705882352941177;
const shapesTransforms: Transformation[] = [
  { type: 'scale', scale: [XENIUM_SCALE, XENIUM_SCALE], input: xy('xy'), output: xy('global') },
];
const imageTransforms: Transformation[] = [
  {
    type: 'identity',
    input: { name: 'cyx', axes: [{ name: 'c' }, { name: 'y' }, { name: 'x' }] },
    output: { name: 'global', axes: [{ name: 'c' }, { name: 'y' }, { name: 'x' }] },
  },
];

describe('toAffine2D', () => {
  it('reads scale factors by axis name, not position', () => {
    // image axes are c, y, x: the y factor comes before the x one
    const t = toAffine2D({ type: 'scale', scale: [1, 3, 2] }, ['c', 'y', 'x']);
    expect(t).toEqual({ ...IDENTITY, a: 2, d: 3 });
  });

  it('reads translations', () => {
    expect(toAffine2D({ type: 'translation', translation: [5, 7] }, ['x', 'y'])).toEqual({
      ...IDENTITY,
      tx: 5,
      ty: 7,
    });
  });

  it('maps affine rows by output axis and columns by input axis', () => {
    const t = toAffine2D(
      {
        type: 'affine',
        affine: [
          [2, 0.5, 10],
          [0.25, 3, 20],
          [0, 0, 1],
        ],
        input: xy('in'),
        output: xy('out'),
      },
      ['x', 'y'],
    );
    expect(apply(t, 1, 1)).toEqual([12.5, 23.25]);
  });

  it('applies sequences in order', () => {
    const t = toAffine2D(
      {
        type: 'sequence',
        transformations: [
          { type: 'scale', scale: [2, 2] },
          { type: 'translation', translation: [1, 0] },
        ],
      },
      ['x', 'y'],
    );
    expect(apply(t, 3, 4)).toEqual([7, 8]); // scale first, then translate
  });

  it('rejects transforms it cannot represent', () => {
    expect(() => toAffine2D({ type: 'mapAxis' }, ['x', 'y'])).toThrow(/Unsupported/);
    expect(() => toAffine2D({ type: 'scale', scale: [1] }, ['z'])).toThrow(/no 'x' axis/);
  });
});

describe('compose / invert', () => {
  it('invert undoes a transform', () => {
    const t: Affine2D = { a: 2, b: 0.3, c: -0.1, d: 1.5, tx: 4, ty: -2 };
    const round = compose(invert(t), t);
    const [x, y] = apply(round, 7, 11);
    expect(x).toBeCloseTo(7);
    expect(y).toBeCloseTo(11);
  });

  it('refuses a singular transform', () => {
    expect(() => invert({ ...IDENTITY, a: 0 })).toThrow(/invertible/);
  });

  it('unitScale is the per-axis magnification', () => {
    expect(unitScale({ ...IDENTITY, a: 4, d: 4 })).toBe(4);
  });
});

describe('coordinate systems', () => {
  it("prefers 'global' when both sides have it", () => {
    const img = [
      { type: 'identity', output: 'aligned' },
      { type: 'identity', output: 'global' },
    ];
    const el = [
      { type: 'identity', output: 'aligned' },
      { type: 'identity', output: 'global' },
    ];
    expect(sharedSystem(img, el)).toBe('global');
  });

  it('falls back to any shared system, or null', () => {
    expect(
      sharedSystem([{ type: 'identity', output: 'a' }], [{ type: 'identity', output: 'a' }]),
    ).toBe('a');
    expect(
      sharedSystem([{ type: 'identity', output: 'a' }], [{ type: 'identity', output: 'b' }]),
    ).toBe(null);
  });

  it('transformTo returns null for a system the element is not in', () => {
    expect(transformTo(shapesTransforms, 'other', ['x', 'y'])).toBeNull();
  });
});

describe('elementToImagePixels', () => {
  it('turns Xenium microns into morphology image pixels', () => {
    const t = elementToImagePixels(imageTransforms, ['c', 'y', 'x'], shapesTransforms, ['x', 'y']);
    const [x, y] = apply(t, 10, 20);
    expect(x).toBeCloseTo(10 * XENIUM_SCALE);
    expect(y).toBeCloseTo(20 * XENIUM_SCALE);
  });

  it('undoes the image transform, including a level-0 scale', () => {
    // image pixels are 2 system units each; shapes are already in system units
    const t = elementToImagePixels(
      [{ type: 'identity', output: 'global' }],
      ['c', 'y', 'x'],
      [{ type: 'identity', output: 'global' }],
      ['x', 'y'],
      { ...IDENTITY, a: 2, d: 2 },
    );
    expect(apply(t, 10, 4)).toEqual([5, 2]);
  });

  it('fails loudly when nothing ties the element to the image', () => {
    expect(() =>
      elementToImagePixels(
        [{ type: 'identity', output: 'a' }],
        ['c', 'y', 'x'],
        [{ type: 'identity', output: 'b' }],
        ['x', 'y'],
      ),
    ).toThrow(/share no coordinate system/);
  });
});
