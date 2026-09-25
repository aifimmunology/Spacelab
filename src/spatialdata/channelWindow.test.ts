import { describe, it, expect } from 'vitest';
import { channelWindow } from './channelWindow';

// numpy.percentile's default linear interpolation, the prep script's reference.
const numpyPercentile = (values: number[], p: number) => {
  const s = [...values].sort((a, b) => a - b);
  const rank = (p / 100) * (s.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.min(lo + 1, s.length - 1);
  return s[lo] + (s[hi] - s[lo]) * (rank - lo);
};

const seeded = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

describe('channelWindow', () => {
  it('matches numpy percentiles on uint16 data (histogram path)', () => {
    const rng = seeded(7);
    const values = Array.from({ length: 5001 }, () => Math.floor(rng() ** 3 * 20000));
    const win = channelWindow(Uint16Array.from(values));
    expect(win.start).toBeCloseTo(numpyPercentile(values, 1), 6);
    expect(win.end).toBeCloseTo(numpyPercentile(values, 99), 6);
    expect(win.min).toBe(Math.trunc(Math.min(...values) * 0.66));
    expect(win.max).toBe(Math.trunc(Math.max(...values) * 0.66));
  });

  it('matches numpy percentiles on float data (sort path)', () => {
    const values = [0.5, 3.25, 1, 8, 2, 13.5, 21];
    const win = channelWindow(Float32Array.from(values));
    expect(win.start).toBeCloseTo(numpyPercentile(values, 1), 5);
    expect(win.end).toBeCloseTo(numpyPercentile(values, 99), 5);
  });

  it('widens a blank channel so the window is never empty', () => {
    const win = channelWindow(new Uint16Array(100).fill(12));
    expect(win.start).toBe(12);
    expect(win.end).toBe(13);
  });

  it('handles a single pixel', () => {
    expect(channelWindow(Uint16Array.from([40]))).toEqual({ min: 26, max: 26, start: 40, end: 41 });
  });
});
