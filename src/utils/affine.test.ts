import { describe, expect, it } from 'vitest';
import { scaleAffine, transformFlatInPlace } from './affine';

describe('transformFlatInPlace', () => {
  it('matches a plain scale loop bit for bit (the allen path)', () => {
    const s = 4.705882352941177;
    const src = new Float32Array([123.456, 7.89, 0, 9042.9375, -1.5, 13.175]);
    const expected = src.map((v) => v * s);
    const got = new Float32Array(src);
    transformFlatInPlace(got, scaleAffine(s));
    expect(Array.from(got)).toEqual(Array.from(expected));
  });

  it('applies rotation and translation', () => {
    const flat = new Float32Array([1, 0, 0, 2]);
    transformFlatInPlace(flat, { a: 0, b: -1, c: 1, d: 0, tx: 10, ty: 20 });
    expect(Array.from(flat)).toEqual([10, 21, 8, 20]);
  });

  it('keeps NaN (no-outline) cells NaN', () => {
    const flat = new Float32Array([Number.NaN, Number.NaN]);
    transformFlatInPlace(flat, scaleAffine(2));
    expect(Number.isNaN(flat[0]) && Number.isNaN(flat[1])).toBe(true);
  });
});
