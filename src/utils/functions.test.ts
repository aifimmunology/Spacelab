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
  sumCellCountsOfVisibleGroups,
  formatContinuousValue,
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
