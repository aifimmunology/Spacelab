import { describe, it, expect } from 'vitest';
import {
  bandOutline,
  MAX_WIDTH_UM,
  buildCategoryChart,
  buildGradientChart,
  categoryBins,
  cumulativeLengths,
  formatTick,
  geneUnavailableReason,
  halfWidthWorld,
  gradientBins,
  readableAngle,
} from './expressionGradient';

describe('halfWidthWorld', () => {
  it('converts µm through the pixel size', () => {
    expect(halfWidthWorld(20, 0.5)).toBe(20);
  });

  it('caps the width at the maximum', () => {
    expect(halfWidthWorld(5000, 1)).toBe(MAX_WIDTH_UM / 2);
  });

  it('is 0 for a width that cannot be measured', () => {
    expect(halfWidthWorld(3, 0)).toBe(0);
    expect(halfWidthWorld(0, 1)).toBe(0);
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

  it('draws grid lines at each inner bin edge, across the band and the chart', () => {
    const g = buildGradientChart({
      path: [0, 100, 40, 100],
      halfWidth: 5,
      bins: gradientBins(Uint32Array.of(0), Float32Array.of(5), Float32Array.of(1), 40, 10),
      umPerUnit: 1,
      side: 'left',
      gene: 'G',
      grid: true,
    })!;
    // Edges at 10, 20, 30: a piece across the band and one across the chart for each.
    expect(g.grid.length).toBe(6);
    const [band] = g.grid;
    expect(band[0][0]).toBeCloseTo(10);
    expect(Math.abs(band[0][1] - band[1][1])).toBeCloseTo(10);
    expect(chart('left').grid).toEqual([]);
  });

  it('labels the band with its width on an axis across it', () => {
    const g = buildGradientChart({
      path: [0, 100, 40, 100],
      halfWidth: 5,
      bins: gradientBins(Uint32Array.of(0), Float32Array.of(5), Float32Array.of(1), 40, 10),
      umPerUnit: 1,
      side: 'left',
      gene: 'G',
      bandLabel: 'Band 10 µm',
    })!;
    expect(g.labels.some((l) => l.title && l.text === 'Band 10 µm')).toBe(true);
    // The band's axis spans its width at the start.
    expect(
      g.axes.some((a) => a.length === 2 && a[0][0] === 0 && Math.abs(a[0][1] - a[1][1]) === 10),
    ).toBe(true);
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

describe('categoryBins', () => {
  // Cells 0-1 are type 0, cell 2 type 1, cell 3 has no label.
  const codes = Int32Array.of(0, 0, 1, -1);

  it('counts each type per bin, with unlabeled cells in the last slot', () => {
    const bins = categoryBins(
      Uint32Array.of(0, 1, 2, 3),
      Float32Array.of(1, 25, 22, 5),
      codes,
      2,
      30,
      10,
    );
    expect(bins.slots).toBe(3);
    expect(Array.from(bins.n)).toEqual([2, 0, 2]);
    // [type 0, type 1, unlabeled] per bin.
    expect(Array.from(bins.counts)).toEqual([1, 0, 1, 0, 0, 0, 1, 1, 0]);
    expect(bins.cells).toBe(4);
  });

  it('counts a code past the categories as unlabeled', () => {
    const bins = categoryBins(Uint32Array.of(0), Float32Array.of(0), Int32Array.of(7), 2, 10, 10);
    expect(Array.from(bins.counts)).toEqual([0, 0, 1]);
  });
});

describe('buildCategoryChart', () => {
  // Bin 0: two of type 0, one of type 1. Bin 1: one of type 1. Bin 2: empty.
  const bins = categoryBins(
    Uint32Array.of(0, 1, 2, 3),
    Float32Array.of(1, 2, 3, 15),
    Int32Array.of(0, 0, 1, 1),
    2,
    30,
    10,
  );
  const chart = (style: 'stacked' | 'lines') =>
    buildCategoryChart({
      path: [0, 100, 30, 100],
      halfWidth: 1,
      bins,
      order: [0, 1],
      style,
      umPerUnit: 1,
      side: 'right',
      title: 'Cell type',
    })!;

  it('stacks each bin to 100% of its cells', () => {
    const c = chart('stacked');
    expect(c.yRange).toEqual([0, 1]);
    // One stretch (bins 0-1) holding both types.
    expect(c.areas.map((a) => a.slot)).toEqual([0, 1]);
    // The top type's upper edge sits at the chart's top all along.
    const top = c.place(0, 1)[1];
    const upper = c.areas[1].points.slice(0, c.areas[1].points.length / 2);
    for (const [, y] of upper) expect(y).toBeCloseTo(top);
    expect(c.labels.some((l) => l.title && l.text === 'Cell type (% of cells)')).toBe(true);
    expect(c.labels.some((l) => l.text === '100%')).toBe(true);
  });

  it('draws a line per type up to the largest share', () => {
    const c = chart('lines');
    expect(c.yRange).toEqual([0, 1]);
    expect(c.lines.map((l) => l.slot)).toEqual([0, 1]);
    expect(c.dots.length).toBe(4);
    const half = buildCategoryChart({
      path: [0, 0, 10, 0],
      halfWidth: 1,
      bins: categoryBins(
        Uint32Array.of(0, 1),
        Float32Array.of(1, 2),
        Int32Array.of(0, 1),
        2,
        10,
        10,
      ),
      order: [0, 1],
      style: 'lines',
      umPerUnit: 1,
      side: 'left',
      title: 'T',
    })!;
    expect(half.yRange).toEqual([0, 0.5]);
  });

  it('draws only the shown types, in place and at the same scale', () => {
    const all = chart('stacked');
    const one = buildCategoryChart({
      path: [0, 100, 30, 100],
      halfWidth: 1,
      bins,
      order: [0, 1],
      style: 'stacked',
      umPerUnit: 1,
      side: 'right',
      title: 'Cell type',
      shown: new Set([1]),
    })!;
    expect(one.areas.map((a) => a.slot)).toEqual([1]);
    // Still stacked on top of type 0, where it sits with every type drawn.
    expect(one.areas[0].points).toEqual(all.areas[1].points);
    const lines = buildCategoryChart({
      path: [0, 100, 30, 100],
      halfWidth: 1,
      bins,
      order: [0, 1],
      style: 'lines',
      umPerUnit: 1,
      side: 'right',
      title: 'Cell type',
      shown: new Set([0]),
    })!;
    expect(lines.lines.map((l) => l.slot)).toEqual([0]);
    expect(lines.dots.every((d) => d.slot === 0)).toBe(true);
    expect(lines.yRange).toEqual(chart('lines').yRange);
    // None shown: the frame stays, with nothing on it.
    const none = buildCategoryChart({
      path: [0, 100, 30, 100],
      halfWidth: 1,
      bins,
      order: [0, 1],
      style: 'stacked',
      umPerUnit: 1,
      side: 'right',
      title: 'Cell type',
      shown: new Set(),
    })!;
    expect(none.areas).toEqual([]);
    expect(none.frame).toEqual(all.frame);
  });

  it('leaves out types missing from a stretch, and still fills a single bin', () => {
    const one = buildCategoryChart({
      path: [0, 0, 10, 0],
      halfWidth: 1,
      bins: categoryBins(Uint32Array.of(0), Float32Array.of(1), Int32Array.of(1), 2, 10, 10),
      order: [1, 0],
      style: 'stacked',
      umPerUnit: 1,
      side: 'left',
      title: 'T',
    })!;
    expect(one.areas.length).toBe(1);
    expect(one.areas[0].slot).toBe(1);
    // Edge, center, edge on each side of the polygon.
    expect(one.areas[0].points.length).toBe(6);
  });
});

describe('geneUnavailableReason', () => {
  it('allows a dense or CSC matrix, and waits while it is being checked', () => {
    expect(geneUnavailableReason(true, 'dense')).toBeNull();
    expect(geneUnavailableReason(true, 'csc')).toBeNull();
    expect(geneUnavailableReason(true, undefined)).toBeNull();
  });

  it('says why without a Transcripts layer or a readable count matrix', () => {
    expect(geneUnavailableReason(false, 'dense')).toMatch(/Transcripts layer/);
    expect(geneUnavailableReason(true, null)).toMatch(/per-cell count matrix/);
    expect(geneUnavailableReason(true, 'csr')).toMatch(/CSR/);
  });
});

describe('bandOutline', () => {
  it('is a closed rectangle around a straight line', () => {
    const ring = bandOutline([0, 0, 10, 0], 2);
    expect(ring).toEqual([
      [0, 2],
      [10, 2],
      [10, -2],
      [0, -2],
      [0, 2],
    ]);
  });

  it('rounds the outside of a bend and mitres the inside', () => {
    // Right along +x, then down +y (screen): the outside of the corner is up-right.
    const ring = bandOutline([0, 0, 10, 0, 10, 10], 2);
    const near = (p: [number, number]) => Math.hypot(p[0] - 10, p[1]);
    // Every outer arc point is the half width from the corner.
    const arc = ring.filter(([x, y]) => x > 10 - 1e-9 && y < 1e-9);
    expect(arc.length).toBeGreaterThan(2);
    for (const p of arc) expect(near(p)).toBeCloseTo(2);
    // The inside corner is where the two inner edges meet.
    expect(ring.some(([x, y]) => Math.abs(x - 8) < 1e-9 && Math.abs(y - 2) < 1e-9)).toBe(true);
    expect(ring[0]).toEqual(ring[ring.length - 1]);
  });

  it('is empty without a length or a width', () => {
    expect(bandOutline([5, 5, 5, 5], 2)).toEqual([]);
    expect(bandOutline([0, 0, 10, 0], 0)).toEqual([]);
  });
});
