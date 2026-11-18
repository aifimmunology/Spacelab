import { describe, it, expect } from 'vitest';
import {
  MAX_WIDTH_CELLS,
  MAX_WIDTH_UM,
  buildGradientChart,
  cumulativeLengths,
  formatTick,
  halfWidthWorld,
  gradientBins,
  readableAngle,
} from './expressionGradient';

describe('halfWidthWorld', () => {
  it('converts µm through the pixel size and cells through the mean cell extent', () => {
    expect(halfWidthWorld('um', 20, 0.5, 40)).toBe(20);
    expect(halfWidthWorld('cells', 3, 0.5, 40)).toBe(60);
  });

  it('caps the width at the maximums', () => {
    expect(halfWidthWorld('um', 500, 1, 40)).toBe(MAX_WIDTH_UM / 2);
    expect(halfWidthWorld('cells', 50, 1, 2)).toBe(MAX_WIDTH_CELLS);
  });

  it('is 0 for a width that cannot be measured', () => {
    expect(halfWidthWorld('cells', 3, 1, 0)).toBe(0);
    expect(halfWidthWorld('um', 3, 0, 1)).toBe(0);
  });
});

describe('cumulativeLengths', () => {
  it('runs through the bends', () => {
    expect(Array.from(cumulativeLengths([0, 0, 3, 4, 3, 10]))).toEqual([0, 5, 11]);
  });
});

describe('gradientBins', () => {
  it('averages each bin and leaves empty bins NaN', () => {
    const values = new Float32Array([1, 3, 5, 100, Number.NaN]);
    const bins = gradientBins(
      new Uint32Array([0, 1, 2, 4]),
      new Float32Array([1, 2, 25, 3]),
      values,
      30,
      10,
    );
    expect(bins.width).toBe(10);
    expect(Array.from(bins.n)).toEqual([2, 0, 1]);
    expect(bins.mean[0]).toBe(2);
    expect(Number.isNaN(bins.mean[1])).toBe(true);
    expect(bins.mean[2]).toBe(5);
    // Two cells, 1 and 3: sample sd sqrt(2), so se 1. One cell: no spread.
    expect(bins.se[0]).toBeCloseTo(1);
    expect(bins.se[2]).toBe(0);
    // The NaN-valued cell is not counted.
    expect(bins.cells).toBe(3);
  });

  it('puts a cell at the very end in the last bin', () => {
    const bins = gradientBins(
      new Uint32Array([0]),
      new Float32Array([30]),
      new Float32Array([7]),
      30,
      10,
    );
    expect(bins.mean[2]).toBe(7);
  });

  it('caps the number of bins', () => {
    const bins = gradientBins(new Uint32Array(0), new Float32Array(0), new Float32Array(0), 1e6, 1);
    expect(bins.n.length).toBe(400);
  });
});

describe('readableAngle', () => {
  it('keeps left-to-right text as is and turns right-to-left text upright', () => {
    expect(readableAngle(1, 0).angle).toBeCloseTo(0);
    expect(readableAngle(1, 0).flipped).toBe(false);
    expect(readableAngle(-1, 0).flipped).toBe(true);
    expect(Math.abs(readableAngle(-1, 0).angle)).toBeCloseTo(0);
    // Up the screen (y down) is +90°.
    expect(readableAngle(0, -1).angle).toBeCloseTo(90);
  });
});

describe('formatTick', () => {
  it('rounds to a readable number of digits', () => {
    expect(formatTick(0)).toBe('0');
    expect(formatTick(250)).toBe('250');
    expect(formatTick(12.34)).toBe('12.3');
    expect(formatTick(0.01234)).toBe('0.012');
  });
});

describe('buildGradientChart', () => {
  const bins = gradientBins(
    new Uint32Array([0, 1, 2]),
    new Float32Array([5, 15, 35]),
    new Float32Array([1, 2, 4]),
    40,
    10,
  );
  const chart = (side: 'left' | 'right') =>
    buildGradientChart({
      path: [0, 100, 100, 100],
      halfWidth: 5,
      bins: { ...bins, width: 25 },
      umPerUnit: 1,
      side,
      gene: 'CD3E',
    })!;

  it('draws on the chosen side of the path', () => {
    // Along +x with y down, "left" is up the screen (smaller y).
    expect(chart('left').curve[0].every(([, y]) => y < 100)).toBe(true);
    expect(chart('right').curve[0].every(([, y]) => y > 100)).toBe(true);
  });

  it('labels both axes', () => {
    const titles = chart('left')
      .labels.filter((l) => l.title)
      .map((l) => l.text);
    expect(titles).toEqual(['Distance along line (µm)', 'CD3E expression']);
    const xTicks = chart('left').labels.filter((l) => !l.title && l.anchor === 'middle');
    expect(xTicks[0].text).toBe('0');
  });

  it('breaks the curve at empty bins', () => {
    const gappy = buildGradientChart({
      path: [0, 0, 30, 0],
      halfWidth: 1,
      bins: gradientBins(
        new Uint32Array([0, 1]),
        new Float32Array([5, 25]),
        new Float32Array([1, 2]),
        30,
        10,
      ),
      umPerUnit: 1,
      side: 'left',
      gene: 'G',
    })!;
    expect(gappy.curve.length).toBe(2);
    expect(gappy.dots.length).toBe(2);
  });

  it('stays continuous through a bend', () => {
    const bent = buildGradientChart({
      path: [0, 0, 50, 0, 50, 50],
      halfWidth: 2,
      bins: gradientBins(
        new Uint32Array([0, 0, 0, 0]),
        new Float32Array([10, 40, 60, 90]),
        new Float32Array([1]),
        100,
        25,
      ),
      umPerUnit: 1,
      side: 'right',
      gene: 'G',
    })!;
    const pts = bent.curve[0];
    for (let i = 1; i < pts.length; i++) {
      expect(Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])).toBeLessThan(60);
    }
  });

  it('shrinks to stay clear of a fold on the inside of a U-turn', () => {
    // Both bends turn the same way: on that side, the middle segment's offset copy
    // shrinks from both ends, and at full size would turn inside out.
    const path = [0, 0, 100, 0, 100, 60, 0, 60];
    const u = gradientBins(
      new Uint32Array([0]),
      new Float32Array([10]),
      new Float32Array([1]),
      260,
      10,
    );
    for (const side of ['left', 'right'] as const) {
      const c = buildGradientChart({ path, halfWidth: 2, bins: u, umPerUnit: 1, side, gene: 'G' })!;
      // The outer edge's middle stretch still runs the way the middle segment does.
      const outer = c.frame.slice(c.frame.length / 2).reverse();
      expect(outer[2][1] - outer[1][1]).toBeGreaterThan(0);
    }
  });

  it('is null for a path with no length', () => {
    expect(
      buildGradientChart({
        path: [5, 5, 5, 5],
        halfWidth: 1,
        bins,
        umPerUnit: 1,
        side: 'left',
        gene: 'G',
      }),
    ).toBeNull();
  });
});
