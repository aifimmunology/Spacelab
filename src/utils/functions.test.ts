import { describe, it, expect } from 'vitest';
import {
  encodeCellIdToStr,
  formatScaleBarDistance,
  niceScaleBarDistance,
  rgbToHex,
  hexToRgb,
  VIRIDIS_STOPS,
  interpolateStops,
  viridisColor,
  valueToScale,
  valueToViridis,
  separateGroups,
  toCellCodes,
  UNLABELED_CELL_CODE,
  sumCellCountsOfVisibleGroups,
  formatContinuousValue,
  viewZoomScalar,
  viewportWorldBounds,
  padBounds,
  boundsContain,
  autoPolygonResolution,
  polygonResolutionLevels,
  crossTabulate,
  numericToCategoricalCodes,
} from './functions';
import cellIdVectors from '../../tests/fixtures/cell_id_vectors.json';

describe('encodeCellIdToStr', () => {
  it('matches the cross-language contract vectors (shared with the Python pipeline tests)', () => {
    for (const { int, cellId, suffix } of cellIdVectors.vectors) {
      expect(encodeCellIdToStr(int, suffix)).toBe(cellId);
    }
  });

  it('encodes the documented 10x reference pair', () => {
    // https://www.10xgenomics.com/support/software/xenium-onboard-analysis — known pair
    expect(encodeCellIdToStr(1437536272)).toBe('ffkpbaba-1');
  });

  it('zero-pads to 8 shifted characters', () => {
    expect(encodeCellIdToStr(0)).toBe('aaaaaaaa-1');
    expect(encodeCellIdToStr(1)).toBe('aaaaaaab-1');
    expect(encodeCellIdToStr(15)).toBe('aaaaaaap-1');
  });

  it('uses the dataset suffix', () => {
    expect(encodeCellIdToStr(1, 7)).toBe('aaaaaaab-7');
  });

  it('throws on non-hex input; out-of-range prefixes are not guarded', () => {
    // Valid Xenium prefixes are uint32. Values above 0xFFFFFFFF are not guarded
    // today — they silently produce a 9-character id (every hex digit still has
    // a shifted mapping). This documents current behavior, not the spec.
    expect(() => encodeCellIdToStr(2 ** 32)).not.toThrow();
    expect(() => encodeCellIdToStr(-1)).toThrow(); // '-' is not a hex character
    expect(() => encodeCellIdToStr(NaN)).toThrow(); // 'NaN' → 'N' invalid
  });
});

describe('formatScaleBarDistance', () => {
  it('formats mm with one decimal at and above 1000 µm', () => {
    expect(formatScaleBarDistance(1000)).toBe('1.0 mm');
    expect(formatScaleBarDistance(1234)).toBe('1.2 mm');
  });

  it('formats whole µm between 1 and 1000', () => {
    expect(formatScaleBarDistance(1)).toBe('1 μm');
    expect(formatScaleBarDistance(999.4)).toBe('999 μm');
  });

  it('formats nm below 1 µm', () => {
    expect(formatScaleBarDistance(0.5)).toBe('500 nm');
    expect(formatScaleBarDistance(0.0004)).toBe('0 nm');
  });
});

describe('niceScaleBarDistance', () => {
  it('snaps to a single significant figure', () => {
    expect(niceScaleBarDistance(870)).toEqual({ distanceUm: 900, label: '900 μm' });
    expect(niceScaleBarDistance(1234)).toEqual({ distanceUm: 1000, label: '1 mm' });
    expect(niceScaleBarDistance(0.87)).toEqual({ distanceUm: 0.9, label: '900 nm' });
  });

  it('can round the leading digit up to 10 of the decade', () => {
    expect(niceScaleBarDistance(960).distanceUm).toBe(1000);
    expect(niceScaleBarDistance(960).label).toBe('1 mm');
  });

  it('returns the placeholder for zero, negative, and non-finite input', () => {
    for (const bad of [0, -5, NaN, Infinity]) {
      expect(niceScaleBarDistance(bad)).toEqual({ distanceUm: 0, label: '… μm' });
    }
  });
});

describe('rgbToHex / hexToRgb', () => {
  it('round-trips RGB triples', () => {
    const cases: [number, number, number][] = [
      [0, 0, 0],
      [255, 255, 255],
      [68, 1, 84],
      [224, 227, 30],
      [12, 34, 56],
    ];
    for (const [r, g, b] of cases) {
      expect(hexToRgb(rgbToHex(r, g, b))).toEqual([r, g, b]);
    }
  });

  it('formats uppercase hex with leading #', () => {
    expect(rgbToHex(255, 0, 170)).toBe('#FF00AA');
  });

  it('parses hex with or without the #', () => {
    expect(hexToRgb('#FF00AA')).toEqual([255, 0, 170]);
    expect(hexToRgb('ff00aa')).toEqual([255, 0, 170]);
  });
});

describe('interpolateStops', () => {
  it('returns the endpoints at t=0 and t=1', () => {
    expect(interpolateStops(0)).toEqual(VIRIDIS_STOPS[0]);
    expect(interpolateStops(1)).toEqual(VIRIDIS_STOPS[VIRIDIS_STOPS.length - 1]);
  });

  it('clamps t outside [0,1]', () => {
    expect(interpolateStops(-3)).toEqual(VIRIDIS_STOPS[0]);
    expect(interpolateStops(42)).toEqual(VIRIDIS_STOPS[VIRIDIS_STOPS.length - 1]);
  });

  it('hits interior stops exactly at segment boundaries', () => {
    // 5 stops → t=0.25 lands exactly on the second stop
    expect(interpolateStops(0.25)).toEqual(VIRIDIS_STOPS[1]);
    expect(interpolateStops(0.5)).toEqual(VIRIDIS_STOPS[2]);
  });

  it('interpolates linearly between two stops', () => {
    const stops: [number, number, number][] = [
      [0, 0, 0],
      [100, 200, 50],
    ];
    expect(interpolateStops(0.5, stops)).toEqual([50, 100, 25]);
  });

  it('falls back for degenerate stop lists', () => {
    expect(interpolateStops(0.5, [[7, 8, 9]])).toEqual([7, 8, 9]);
    expect(interpolateStops(0.5, [])).toEqual([128, 128, 128]);
  });

  it('viridisColor is interpolateStops over the viridis palette', () => {
    expect(viridisColor(0.37)).toEqual(interpolateStops(0.37, VIRIDIS_STOPS));
  });
});

describe('valueToScale / valueToViridis', () => {
  it('maps min→first stop and max→last stop', () => {
    expect(valueToViridis(10, 10, 20)).toEqual(VIRIDIS_STOPS[0]);
    expect(valueToViridis(20, 10, 20)).toEqual(VIRIDIS_STOPS[VIRIDIS_STOPS.length - 1]);
  });

  it('returns gray for non-finite values', () => {
    expect(valueToViridis(NaN, 0, 1)).toEqual([128, 128, 128]);
    expect(valueToViridis(Infinity, 0, 1)).toEqual([128, 128, 128]);
  });

  it('uses the mid color for a degenerate domain', () => {
    expect(valueToViridis(5, 5, 5)).toEqual(interpolateStops(0.5, VIRIDIS_STOPS));
    expect(valueToViridis(5, NaN, 10)).toEqual(interpolateStops(0.5, VIRIDIS_STOPS));
  });

  it('valueToViridis equals valueToScale with the viridis stops', () => {
    expect(valueToViridis(3, 0, 10)).toEqual(valueToScale(3, 0, 10, VIRIDIS_STOPS));
  });
});

describe('separateGroups', () => {
  it('buckets indices by code value', () => {
    const codes = new Uint8Array([1, 0, 1, 2, 0]);
    expect(separateGroups(codes)).toEqual({
      0: [1, 4],
      1: [0, 2],
      2: [3],
    });
  });

  it('returns an empty object for empty input', () => {
    expect(separateGroups(new Uint8Array(0))).toEqual({});
  });

  it('leaves unlabeled cells out of every group', () => {
    const codes = new Uint8Array([0, UNLABELED_CELL_CODE, 1, UNLABELED_CELL_CODE]);
    expect(separateGroups(codes)).toEqual({ 0: [0], 1: [2] });
  });
});

describe('toCellCodes', () => {
  it('keeps valid codes and marks the rest unlabeled', () => {
    expect(Array.from(toCellCodes(Int8Array.from([2, -1, 0, 3]), 3))).toEqual([
      2,
      UNLABELED_CELL_CODE,
      0,
      UNLABELED_CELL_CODE,
    ]);
    expect(Array.from(toCellCodes([1.5, Number.NaN], 3))).toEqual([
      UNLABELED_CELL_CODE,
      UNLABELED_CELL_CODE,
    ]);
  });
});

describe('sumCellCountsOfVisibleGroups', () => {
  it('sums lengths of visible groups only', () => {
    const counts = { 0: [1, 2, 3], 1: [8, 9] };
    expect(sumCellCountsOfVisibleGroups(counts, { 0: true, 1: false })).toBe(3);
    expect(sumCellCountsOfVisibleGroups(counts, { 0: true, 1: true })).toBe(5);
    expect(sumCellCountsOfVisibleGroups(counts, {})).toBe(0);
  });
});

describe('formatContinuousValue', () => {
  it('formats zero and non-finite values', () => {
    expect(formatContinuousValue(0)).toBe('0');
    expect(formatContinuousValue(NaN)).toBe('—');
    expect(formatContinuousValue(Infinity)).toBe('—');
  });

  it('uses exponential form at |v| >= 1000 and |v| < 0.01', () => {
    expect(formatContinuousValue(1000)).toBe('1.00e+3');
    expect(formatContinuousValue(-12345)).toBe('-1.23e+4');
    expect(formatContinuousValue(0.005)).toBe('5.00e-3');
  });

  it('uses 3 significant digits with trailing zeros trimmed in between', () => {
    expect(formatContinuousValue(999.4)).toBe('999');
    expect(formatContinuousValue(0.01)).toBe('0.01');
    expect(formatContinuousValue(1.23456)).toBe('1.23');
    expect(formatContinuousValue(2.5)).toBe('2.5');
  });
});

describe('viewZoomScalar', () => {
  it('returns a finite scalar zoom as-is', () => {
    expect(viewZoomScalar({ zoom: -2.5 })).toBe(-2.5);
  });

  it('takes the x component of a per-axis zoom pair', () => {
    expect(viewZoomScalar({ zoom: [-1, -3] })).toBe(-1);
  });

  it('returns null for a missing or non-finite zoom', () => {
    expect(viewZoomScalar(null)).toBeNull();
    expect(viewZoomScalar({})).toBeNull();
    expect(viewZoomScalar({ zoom: NaN })).toBeNull();
  });
});

describe('viewportWorldBounds', () => {
  it('computes the visible world rect from target, zoom, and canvas size', () => {
    // zoom 0 → 1 px per world unit, so an 800x600 canvas sees 800x600 world units
    expect(viewportWorldBounds({ target: [100, 200], zoom: 0 }, 800, 600)).toEqual([
      -300, -100, 500, 500,
    ]);
    // zoom 1 → 2 px per world unit → half the extent
    expect(viewportWorldBounds({ target: [0, 0], zoom: 1 }, 800, 600)).toEqual([
      -200, -150, 200, 150,
    ]);
  });

  it('supports a per-axis zoom pair', () => {
    expect(viewportWorldBounds({ target: [0, 0], zoom: [1, 0] }, 800, 600)).toEqual([
      -200, -300, 200, 300,
    ]);
  });

  it('returns null without a target, zoom, or positive canvas size', () => {
    expect(viewportWorldBounds(null, 800, 600)).toBeNull();
    expect(viewportWorldBounds({ target: [0, 0] }, 800, 600)).toBeNull();
    expect(viewportWorldBounds({ zoom: 0 }, 800, 600)).toBeNull();
    expect(viewportWorldBounds({ target: [0, 0], zoom: 0 }, 0, 600)).toBeNull();
  });
});

describe('padBounds', () => {
  it('grows the rect by a fraction of its own size', () => {
    expect(padBounds([0, 0, 100, 50], 0.1)).toEqual([-10, -5, 110, 55]);
  });

  it('never pads by less than minPad', () => {
    expect(padBounds([0, 0, 10, 10], 0.1, 40)).toEqual([-40, -40, 50, 50]);
  });
});

describe('boundsContain', () => {
  it('is true only when inner lies entirely within outer', () => {
    expect(boundsContain([0, 0, 10, 10], [1, 1, 9, 9])).toBe(true);
    expect(boundsContain([0, 0, 10, 10], [0, 0, 10, 10])).toBe(true);
    expect(boundsContain([0, 0, 10, 10], [-1, 1, 9, 9])).toBe(false);
    expect(boundsContain([0, 0, 10, 10], [1, 1, 9, 11])).toBe(false);
  });
});

describe('autoPolygonResolution', () => {
  const thresholds = { medium: 5, high: 24 };

  it('picks the level from the on-screen cell size (extent x 2^zoom)', () => {
    // 40 world units at zoom -4 → 2.5 px → low
    expect(autoPolygonResolution(40, -4, thresholds)).toBe('low');
    // 40 at zoom -3 → 5 px → medium
    expect(autoPolygonResolution(40, -3, thresholds)).toBe('medium');
    // 40 at zoom 0 → 40 px → high
    expect(autoPolygonResolution(40, 0, thresholds)).toBe('high');
  });

  it('promotes immediately at a threshold regardless of the current level', () => {
    expect(autoPolygonResolution(40, 0, thresholds, 'low', 0.75)).toBe('high');
  });

  it('holds the current level inside the sticky band on the way down', () => {
    // 40 x 2^-3.2 ≈ 4.35 px: below medium's 5 px entry but above 5 x 0.75
    expect(autoPolygonResolution(40, -3.2, thresholds, 'medium', 0.75)).toBe('medium');
    // without a current level the same size resolves to low
    expect(autoPolygonResolution(40, -3.2, thresholds)).toBe('low');
  });

  it('demotes once the cell shrinks past the hysteresis fraction', () => {
    // 40 x 2^-3.5 ≈ 3.5 px < 5 x 0.75 → the band no longer holds
    expect(autoPolygonResolution(40, -3.5, thresholds, 'medium', 0.75)).toBe('low');
  });

  it('skips straight past the band on a large zoom-out', () => {
    expect(autoPolygonResolution(40, -6, thresholds, 'high', 0.75)).toBe('low');
  });
});

describe('polygonResolutionLevels', () => {
  const S = { low: 4, medium: 2, high: 1 };

  // Mirror of writePolygon, so a [floats, step] pair can be checked against the
  // consumer that has to live with it rather than only against arithmetic.
  const writePolygon = (polygonOffset: number, [nVerts, step]: [number, number]) => {
    const src = Array.from({ length: polygonOffset }, (_, i) => i);
    const dst: (number | null)[] = new Array(nVerts).fill(null);
    if (nVerts === polygonOffset) {
      for (let i = 0; i < nVerts; i++) dst[i] = src[i];
    } else {
      dst[0] = src[0];
      dst[1] = src[1];
      let j = 2;
      for (let k = step; j < nVerts - 2 && k < polygonOffset - 2; k += step, j += 2) {
        dst[j] = src[k];
        dst[j + 1] = src[k + 1];
      }
    }
    dst[nVerts - 2] = dst[0];
    dst[nVerts - 1] = dst[1];
    return dst;
  };

  it('reproduces the hand-tuned low level for the common 50-float layout', () => {
    expect(polygonResolutionLevels(50, S).low).toEqual([14, 8]);
  });

  it('keeps every vertex at high, hitting the verbatim copy path', () => {
    expect(polygonResolutionLevels(50, S).high).toEqual([50, 2]);
    expect(polygonResolutionLevels(26, S).high).toEqual([26, 2]);
  });

  it('scales to a dataset with a different polygon_offset', () => {
    const l = polygonResolutionLevels(26, S);
    expect(l.low).toEqual([8, 8]);
    expect(l.medium).toEqual([14, 4]);
  });

  it('always yields an even step, so x and y are never read out of phase', () => {
    for (const offset of [26, 50, 34, 18, 12]) {
      const l = polygonResolutionLevels(offset, S);
      for (const lvl of [l.low, l.medium, l.high]) {
        expect(lvl[1] % 2).toBe(0);
        expect(lvl[0] % 2).toBe(0);
      }
    }
  });

  it('never asks for more vertices than the source can fill', () => {
    // A pair that overruns leaves the tail of each polygon at (0,0), which
    // draws a spike to the origin.
    for (const offset of [26, 50, 34, 18, 12]) {
      const l = polygonResolutionLevels(offset, S);
      for (const lvl of [l.low, l.medium, l.high]) {
        expect(writePolygon(offset, lvl)).not.toContain(null);
      }
    }
  });

  it('closes every ring at every level', () => {
    for (const offset of [26, 50, 34, 18, 12, 8]) {
      const l = polygonResolutionLevels(offset, S);
      for (const [nVerts] of [l.low, l.medium, l.high]) {
        const dst = writePolygon(offset, [nVerts, polygonResolutionLevels(offset, S).low[1]]);
        expect(dst[nVerts - 2]).toBe(dst[0]);
        expect(dst[nVerts - 1]).toBe(dst[1]);
      }
    }
  });

  it('refuses to coarsen a small polygon below a triangle', () => {
    // 8 floats = 4 points = 3 distinct; a stride of 4 would leave a sliver.
    const l = polygonResolutionLevels(10, S);
    for (const lvl of [l.low, l.medium, l.high]) {
      expect(lvl[0] / 2 - 1).toBeGreaterThanOrEqual(3);
    }
  });

  it('hands back the source unchanged when it is too small to decimate', () => {
    expect(polygonResolutionLevels(8, S)).toEqual({
      low: [8, 2],
      medium: [8, 2],
      high: [8, 2],
    });
  });

  it('degrades a missing polygon_offset to zero rather than NaN', () => {
    // NaN would reach the worker and size its buffers.
    for (const bad of [0, -8, Number.NaN, Number.POSITIVE_INFINITY]) {
      const l = polygonResolutionLevels(bad, S);
      for (const lvl of [l.low, l.medium, l.high]) {
        expect(lvl).toEqual([0, 2]);
      }
    }
  });
});

describe('crossTabulate', () => {
  it('counts secondary categories within each primary group', () => {
    // cells 0-5; primary: A = {0,1,2}, B = {3,4}; cell 5 in no group
    const groups = { 0: [0, 1, 2], 1: [3, 4] };
    const secondary = new Uint8Array([0, 1, 1, 2, 2, 0]);
    const counts = crossTabulate(groups, secondary, 2, 3);
    expect(Array.from(counts)).toEqual([1, 2, 0, 0, 0, 2]);
  });

  it('skips cells unlabeled in the secondary annotation', () => {
    const groups = { 0: [0, 1, 2] };
    const secondary = new Uint8Array([0, UNLABELED_CELL_CODE, 1]);
    expect(Array.from(crossTabulate(groups, secondary, 1, 2))).toEqual([1, 1]);
  });

  it('leaves a row empty for a primary code with no cells', () => {
    const counts = crossTabulate({ 1: [0] }, new Uint8Array([0]), 2, 1);
    expect(Array.from(counts)).toEqual([0, 1]);
  });
});

describe('numericToCategoricalCodes', () => {
  it('numbers the distinct values ascending and marks NaN unlabeled', () => {
    const { cats, codes } = numericToCategoricalCodes([10, 2, NaN, 10, 2]);
    expect(cats).toEqual(['2', '10']);
    expect(Array.from(codes)).toEqual([1, 0, UNLABELED_CELL_CODE, 1, 0]);
  });
});
