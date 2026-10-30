import { describe, expect, it } from 'vitest';

import { intensityHistogram } from './ChannelHistogram';

describe('intensityHistogram', () => {
  it('bins values over [min, max] and clamps out-of-range ones to the end bins', () => {
    const data = new Uint16Array([0, 1, 2, 5, 9, 10, 500]);
    expect(Array.from(intensityHistogram(data, 1, 11, 5))).toEqual([3, 0, 1, 0, 3]);
  });

  it('skips non-finite values', () => {
    const data = new Float32Array([Number.NaN, 0.5, Number.POSITIVE_INFINITY]);
    expect(Array.from(intensityHistogram(data, 0, 1, 2))).toEqual([0, 1]);
  });

  it('returns empty counts for an empty range', () => {
    expect(Array.from(intensityHistogram(new Uint8Array([3, 4]), 5, 5, 3))).toEqual([0, 0, 0]);
  });
});
