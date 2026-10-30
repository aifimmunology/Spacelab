/**
 * For more info, see:
 * https://www.10xgenomics.com/support/software/xenium-onboard-analysis/latest/advanced/xoa-output-zarr#cellID
 */
export function encodeCellIdToStr(cellIdPrefix: number, datasetSuffix: number = 1): string {
  // convert prefix to 8-character hex string
  const hexStr = cellIdPrefix.toString(16).padStart(8, '0');

  // shift hex chars from [0-9a-f] to [a-p]
  const hexToShifted: Record<string, string> = {
    '0': 'a',
    '1': 'b',
    '2': 'c',
    '3': 'd',
    '4': 'e',
    '5': 'f',
    '6': 'g',
    '7': 'h',
    '8': 'i',
    '9': 'j',
    a: 'k',
    b: 'l',
    c: 'm',
    d: 'n',
    e: 'o',
    f: 'p',
  };

  const shiftedStr = Array.from(hexStr)
    .map((char) => {
      const shifted = hexToShifted[char.toLowerCase()];
      if (!shifted) {
        throw new Error(`Invalid hex character '${char}' in cell ID prefix`);
      }
      return shifted;
    })
    .join('');

  return `${shiftedStr}-${datasetSuffix}`;
}

/**
 * Format a distance in micrometers for the scale-bar legend.
 * Uses one decimal place for mm (e.g. 1.2 mm, 1.1 mm), and whole
 * numbers for μm and nm.
 */
export const formatScaleBarDistance = (distanceUm: number): string => {
  if (distanceUm >= 1000) {
    return `${(distanceUm / 1000).toFixed(1)} mm`;
  } else if (distanceUm < 1) {
    return `${Math.round(distanceUm * 1000)} nm`;
  } else {
    return `${Math.round(distanceUm)} μm`;
  }
};

/**
 * Snap a raw µm distance to a "nice" single-significant-figure value
 * (…, 2 mm, 1 mm, 900 µm, 800 µm, …, 10 µm, 900 nm, …) so the scale bar always
 * reads as a clean round number. Returns the snapped distance (in µm) — which the
 * bar's pixel length is derived from — alongside its formatted label.
 */
export const niceScaleBarDistance = (distanceUm: number): { distanceUm: number; label: string } => {
  if (!(distanceUm > 0) || !Number.isFinite(distanceUm)) {
    return { distanceUm: 0, label: '… μm' };
  }
  const pow = 10 ** Math.floor(Math.log10(distanceUm));
  const lead = Math.round(distanceUm / pow); // leading digit, 1..10
  const nice = lead * pow;

  let label: string;
  if (nice >= 1000) {
    label = `${Math.round(nice / 1000)} mm`;
  } else if (nice < 1) {
    label = `${Math.round(nice * 1000)} nm`;
  } else {
    label = `${Math.round(nice)} μm`;
  }
  return { distanceUm: nice, label };
};

export const rgbToHex = (r: number, g: number, b: number): string => {
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1).toUpperCase()}`;
};

/**
 * 5-stop viridis palette (dark purple -> yellow). Shared by the lasso
 * density map and continuous cell-annotation coloring/legends.
 */
export const VIRIDIS_STOPS: [number, number, number][] = [
  [68, 1, 84],
  [62, 74, 137],
  [38, 130, 142],
  [39, 176, 105],
  [224, 227, 30],
];

/**
 * Map t in [0,1] to an interpolated RGB color over an arbitrary ordered list of
 * color stops (low -> high). Generalizes the viridis interpolation so a custom
 * continuous scale can reuse the exact same logic (smoothed to be linear).
 */
export const interpolateStops = (
  t: number,
  stops: [number, number, number][] = VIRIDIS_STOPS,
): [number, number, number] => {
  // A single (or empty) stop list has nothing to interpolate; return it as-is.
  if (!stops || stops.length < 2) return stops?.[0] ?? [128, 128, 128];
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
  const segments = stops.length - 1;
  const scaled = clamped * segments;
  const i = Math.min(Math.floor(scaled), segments - 1);
  const f = scaled - i;
  const [r0, g0, b0] = stops[i];
  const [r1, g1, b1] = stops[i + 1];
  return [
    Math.round(r0 + (r1 - r0) * f),
    Math.round(g0 + (g1 - g0) * f),
    Math.round(b0 + (b1 - b0) * f),
  ];
};

/** Map t in [0,1] to an interpolated viridis RGB color. */
export const viridisColor = (t: number): [number, number, number] =>
  interpolateStops(t, VIRIDIS_STOPS);

/**
 * Which of `bins` equal-width bins over [min, max] a value falls in (clamped to the
 * ends). The tiny tolerance keeps a value that sits exactly on a bin edge, such as a
 * whole-number count against whole-number bin widths, from dropping into the lower
 * bin through floating-point error in (v - min) / span * bins.
 */
export const histogramBinIndex = (
  value: number,
  min: number,
  max: number,
  bins: number,
): number => {
  const b = Math.floor(((value - min) / (max - min)) * bins + 1e-9);
  return b < 0 ? 0 : b >= bins ? bins - 1 : b;
};

/**
 * Map a continuous value to a color over [min, max] using the given stops
 * (viridis by default). Returns gray for NaN/non-finite values; uses the mid
 * color when min === max.
 */
export const valueToScale = (
  value: number,
  min: number,
  max: number,
  stops: [number, number, number][] = VIRIDIS_STOPS,
): [number, number, number] => {
  if (!Number.isFinite(value)) return [128, 128, 128];
  if (max === min || !Number.isFinite(max) || !Number.isFinite(min)) {
    return interpolateStops(0.5, stops);
  }
  return interpolateStops((value - min) / (max - min), stops);
};

/**
 * Map a continuous value to a viridis color over [min, max].
 * Returns gray for NaN/non-finite values; uses the mid color when min === max.
 */
export const valueToViridis = (value: number, min: number, max: number): [number, number, number] =>
  valueToScale(value, min, max, VIRIDIS_STOPS);

export const hexToRgb = (hex: string): [number, number, number] => {
  const bigint = parseInt(hex.replace('#', ''), 16);
  return [(bigint >> 16) & 255, (bigint >> 8) & 255, bigint & 255];
};

// The code of a cell with no label in the selected annotation (a missing value,
// e.g. a cell filtered out in QC). It belongs to no group, so it is not drawn,
// listed in the legend or counted. Categories are capped well below it
// (MAX_PLOTTABLE_CATEGORIES).
export const UNLABELED_CELL_CODE = 255;

// Per-cell category codes as the cells layer stores them: valid codes kept,
// anything else (negative, past the categories, non-integer) unlabeled.
export const toCellCodes = (codes: ArrayLike<number>, nCategories: number): Uint8Array => {
  const out = new Uint8Array(codes.length);
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i];
    out[i] = Number.isInteger(c) && c >= 0 && c < nCategories ? c : UNLABELED_CELL_CODE;
  }
  return out;
};

// A numeric column colored as discrete categories (cluster ids, or a manifest
// continuous:false override): one category per distinct integer value, ascending,
// and each cell's code. Missing (NaN) values are unlabeled.
export const numericToCategoricalCodes = (
  raw: ArrayLike<number>,
): { cats: string[]; codes: Uint8Array } => {
  const uniqueSorted = Array.from(new Set(Array.from(raw)))
    .filter((v) => Number.isFinite(v))
    .sort((a, b) => a - b);
  const codeOf = new Map<number, number>(uniqueSorted.map((v, i) => [v, i]));
  const codes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    codes[i] = Number.isFinite(raw[i])
      ? (codeOf.get(raw[i]) ?? UNLABELED_CELL_CODE)
      : UNLABELED_CELL_CODE;
  }
  return { cats: uniqueSorted.map((v) => String(v)), codes };
};

// Cells per (primary group, secondary category), flat row-major: entry
// [p * nSecondary + s]. `groups` is the primary annotation's cell indices by code;
// cells unlabeled in the secondary annotation are not counted.
export const crossTabulate = (
  groups: Record<number, ArrayLike<number>>,
  secondaryCodes: Uint8Array,
  nPrimary: number,
  nSecondary: number,
): Uint32Array => {
  const counts = new Uint32Array(nPrimary * nSecondary);
  for (let p = 0; p < nPrimary; p++) {
    const cells = groups[p];
    if (!cells) continue;
    const row = p * nSecondary;
    for (let i = 0; i < cells.length; i++) {
      const s = secondaryCodes[cells[i]];
      if (s < nSecondary) counts[row + s]++;
    }
  }
  return counts;
};

export function separateGroups(codes: Uint8Array): Record<number, number[]> {
  // separate array of cell codes by annotation group/label
  // codes is a int encoded label
  // cats are the string labels for each code index
  const indexObj = {} as Record<number, number[]>;

  for (let i = 0, len = codes.length; i < len; i++) {
    const value = codes[i];
    if (value === UNLABELED_CELL_CODE) continue;
    indexObj[value] ??= [];
    indexObj[value].push(i);
  }

  return indexObj;
}

// A numeric zarr chunk as plain numbers. int64/uint64 columns decode to
// BigInt64Array, which every typed-array constructor and Math call rejects;
// other numeric arrays pass through untouched (same precision, no copy).
export const toNumberArray = (data: ArrayLike<number | bigint>): ArrayLike<number> => {
  if (!(data instanceof BigInt64Array || data instanceof BigUint64Array)) {
    return data as ArrayLike<number>;
  }
  const out = new Float64Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = Number(data[i]);
  return out;
};

// given object of data {0: [1, 2, 3], 1: [8, 9], ...} and object of bools for each key
// {0: true, 1: false, ...}, return the total length of keys of the first object if true
// in the second object (result: 3, since 0 is true and len=3, and 1 is false and len=2).
export const sumCellCountsOfVisibleGroups = (
  counts: { [key: number]: number[] },
  visibility: { [key: number]: boolean },
): number => {
  return Object.entries(counts).reduce((acc, [key, arr]) => {
    return visibility[+key] ? acc + arr.length : acc;
  }, 0);
};

/** Compact numeric formatting for continuous values (legends, tooltips). */
export const formatContinuousValue = (v: number): string => {
  if (!Number.isFinite(v)) return '—';
  if (v === 0) return '0';
  const abs = Math.abs(v);
  if (abs >= 1000 || abs < 0.01) return v.toExponential(2);
  return Number(v.toPrecision(3)).toString();
};

// ---- Orthographic view-window geometry (cell-polygon culling) ----

/** The zoom of an orthographic view state as a scalar (deck.gl allows a per-axis pair). */
export const viewZoomScalar = (
  detail: { zoom?: number | number[] } | null | undefined,
): number | null => {
  const zoom = detail?.zoom;
  const z = Array.isArray(zoom) ? zoom[0] : zoom;
  return typeof z === 'number' && Number.isFinite(z) ? z : null;
};

/**
 * World-space [minX, minY, maxX, maxY] currently visible in an orthographic
 * deck.gl view, given the canvas size in CSS pixels. Orthographic zoom is
 * log2(pixels per world unit), so the visible extent is size / 2^zoom.
 */
export const viewportWorldBounds = (
  detail: { target?: number[]; zoom?: number | number[] } | null | undefined,
  width: number,
  height: number,
): [number, number, number, number] | null => {
  const target = detail?.target;
  if (!target || target.length < 2 || !(width > 0) || !(height > 0)) return null;
  const zoom = detail?.zoom;
  const zx = Array.isArray(zoom) ? zoom[0] : zoom;
  const zy = Array.isArray(zoom) ? (zoom[1] ?? zoom[0]) : zoom;
  if (typeof zx !== 'number' || !Number.isFinite(zx)) return null;
  if (typeof zy !== 'number' || !Number.isFinite(zy)) return null;
  const halfW = width / 2 / 2 ** zx;
  const halfH = height / 2 / 2 ** zy;
  return [target[0] - halfW, target[1] - halfH, target[0] + halfW, target[1] + halfH];
};

/** Grow a rect by `frac` of its own width/height, but never by less than `minPad`. */
export const padBounds = (
  bounds: [number, number, number, number],
  frac: number,
  minPad = 0,
): [number, number, number, number] => {
  const padX = Math.max((bounds[2] - bounds[0]) * frac, minPad);
  const padY = Math.max((bounds[3] - bounds[1]) * frac, minPad);
  return [bounds[0] - padX, bounds[1] - padY, bounds[2] + padX, bounds[3] + padY];
};

/** True when `inner` lies entirely within `outer`. */
export const boundsContain = (
  outer: [number, number, number, number],
  inner: [number, number, number, number],
): boolean =>
  outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3];

/**
 * Resolution level for the current zoom: how many CSS pixels a typical cell
 * covers on screen (its world-space extent scaled by 2^zoom), compared against
 * the per-level thresholds. Zoomed way out -> low, zoomed in far -> high.
 *
 * `currentLevel` (the level in force) makes the boundaries sticky: a level is
 * promoted the moment its threshold is met, but demoted only once the cell
 * shrinks to `hysteresis` x the threshold it was admitted at. Without that,
 * jitter around a boundary rebuilds geometry on every wobble. A zoom-out large
 * enough to clear the band skips straight to the level it lands in.
 */
export const autoPolygonResolution = (
  cellSizeWorld: number,
  zoom: number,
  thresholds: { medium: number; high: number },
  currentLevel?: 'low' | 'medium' | 'high' | null,
  hysteresis = 1,
): 'low' | 'medium' | 'high' => {
  const cellPx = cellSizeWorld * 2 ** zoom;
  const plain = cellPx >= thresholds.high ? 'high' : cellPx >= thresholds.medium ? 'medium' : 'low';
  if (!currentLevel || currentLevel === plain) return plain;

  const rank = { low: 0, medium: 1, high: 2 };
  if (rank[plain] < rank[currentLevel]) {
    const entry = currentLevel === 'high' ? thresholds.high : thresholds.medium;
    if (cellPx >= entry * hysteresis) return currentLevel; // still inside the sticky band
  }
  return plain;
};

/**
 * Per-level [floats, step] pairs for a dataset, derived from its
 * `polygon_offset` (the stored floats per polygon, from cells/.zattrs).
 *
 * That value is per-dataset — 50 floats (25 points) on most Xenium runs, 26
 * (13 points) on others — so the pairs cannot be constants. Both halves have
 * to agree with it: `step` must be even or x and y are read out of phase, and
 * the float count must be exactly what the source can supply or the tail of
 * each polygon is left at (0, 0), drawing a spike to the origin.
 *
 * Stored polygons are closed rings (last point repeats the first), so the
 * distinct vertex count is `points - 1`. Each level keeps every `stride`-th of
 * those, then re-closes: hence `2 * (kept + 1)` floats.
 */
export const polygonResolutionLevels = (
  polygonOffset: number,
  strides: { low: number; medium: number; high: number },
  minDistinct = 3,
): { low: [number, number]; medium: [number, number]; high: [number, number] } => {
  // A missing offset degrades to zero-length rather than NaN, which would
  // otherwise reach the worker and size its buffers.
  const points = Number.isFinite(polygonOffset) ? Math.max(0, Math.floor(polygonOffset / 2)) : 0;
  // too small to decimate: hand back the source unchanged at every level
  if (points < minDistinct + 1) {
    const verbatim: [number, number] = [points * 2, 2];
    return { low: verbatim, medium: verbatim, high: verbatim };
  }
  const distinct = points - 1; // the closing point repeats vertex 0

  const level = (stride: number): [number, number] => {
    // never coarsen past a triangle, however aggressive the stride
    const s = Math.max(1, Math.min(Math.round(stride), Math.floor(distinct / minDistinct)));
    const kept = Math.ceil(distinct / s); // vertices at 0, s, 2s, ... < distinct
    return [2 * (kept + 1), 2 * s];
  };

  return {
    low: level(strides.low),
    medium: level(strides.medium),
    high: level(strides.high),
  };
};
