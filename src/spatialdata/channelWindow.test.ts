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
    expect(win.end).toBeCloseTo(numpyPercentile(values, 99.9), 6);
    expect(win.min).toBe(Math.trunc(Math.min(...values) * 0.66));
    expect(win.max).toBe(
      Math.max(Math.trunc(Math.max(...values) * 0.66), Math.ceil(numpyPercentile(values, 99.9))),
    );
  });

  it('matches numpy percentiles on float data (sort path)', () => {
    const values = [0.5, 3.25, 1, 8, 2, 13.5, 21];
    const win = channelWindow(Float32Array.from(values));
    expect(win.start).toBeCloseTo(numpyPercentile(values, 1), 5);
    expect(win.end).toBeCloseTo(numpyPercentile(values, 99.9), 5);
  });

  it('keeps the slider bounds wide enough to hold the default window', () => {
    // A few bright pixels: p99.9 lands above 0.66x the max.
    const values = [...new Array(990).fill(100), ...new Array(10).fill(1000)];
    const win = channelWindow(Uint16Array.from(values));
    expect(win.end).toBeGreaterThan(Math.trunc(1000 * 0.66));
    expect(win.max).toBeGreaterThanOrEqual(win.end);
    expect(win.min).toBeLessThanOrEqual(win.start);
  });

  it('widens a blank channel so the window is never empty', () => {
    const win = channelWindow(new Uint16Array(100).fill(12));
    expect(win.start).toBe(12);
    expect(win.end).toBe(13);
  });

  it('handles a single pixel', () => {
    expect(channelWindow(Uint16Array.from([40]))).toEqual({ min: 26, max: 41, start: 40, end: 41 });
  });
});
