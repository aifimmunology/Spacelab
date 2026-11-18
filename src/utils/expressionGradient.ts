// Expression gradients: a gene's per-cell expression along a drawn path, binned by
// distance and drawn as a chart beside the path, in world space. Pure geometry
// and binning, kept free of deck.gl so it can be unit-tested.
//
// World space here is the tissue's (image pixels, y down). A path is a flat
// [x0, y0, x1, y1, ...] array of 2 to MAX_PATH_POINTS points.

import { niceScaleBarDistance } from './functions';

export const MAX_PATH_POINTS = 5;
export const MAX_WIDTH_UM = 100;
export const MAX_WIDTH_CELLS = 10;
// Bins are this many µm by default, about a cell across.
export const DEFAULT_BIN_UM = 10;
// A very long path at a small bin size would draw a dense, unreadable curve.
const MAX_BINS = 400;

export type WidthMode = 'um' | 'cells';
export type ChartSide = 'left' | 'right';

// The band's half width in world units. A width in cells is the tissue's mean
// cell extent times the count: an approximation, but one that reads as "n cells".
export const halfWidthWorld = (
  mode: WidthMode,
  value: number,
  umPerUnit: number,
  cellSizeWorld: number,
): number => {
  const capped = mode === 'um' ? Math.min(value, MAX_WIDTH_UM) : Math.min(value, MAX_WIDTH_CELLS);
  const width = mode === 'um' ? capped / umPerUnit : capped * cellSizeWorld;
  return Number.isFinite(width) && width > 0 ? width / 2 : 0;
};

// Distance from the first point to each point.
export const cumulativeLengths = (path: ArrayLike<number>): Float64Array => {
  const n = path.length / 2;
  const cum = new Float64Array(Math.max(n, 0));
  for (let i = 1; i < n; i++) {
    cum[i] =
      cum[i - 1] + Math.hypot(path[2 * i] - path[2 * i - 2], path[2 * i + 1] - path[2 * i - 1]);
  }
  return cum;
};

export interface GradientBins {
  // Bin width in world units; bin b covers [b * width, (b + 1) * width).
  width: number;
  // Cells per bin, and their mean and standard error (NaN where a bin has no cells).
  n: Uint32Array;
  mean: Float32Array;
  se: Float32Array;
  cells: number;
}

// Mean expression of the band's cells, per distance bin. `indices` and
// `distances` are the worker's hits; `values` is the gene's column over every
// cell. Cells with a non-finite value are left out.
export const gradientBins = (
  indices: Uint32Array,
  distances: Float32Array,
  values: Float32Array,
  length: number,
  binWorld: number,
): GradientBins => {
  const nBins = Math.max(1, Math.min(MAX_BINS, Math.ceil(length / binWorld) || 1));
  const width = length > 0 ? length / nBins : 1;
  const n = new Uint32Array(nBins);
  const sum = new Float64Array(nBins);
  const sumSq = new Float64Array(nBins);
  let cells = 0;
  for (let k = 0; k < indices.length; k++) {
    const v = values[indices[k]];
    if (!Number.isFinite(v)) continue;
    let b = Math.floor(distances[k] / width);
    if (b < 0) b = 0;
    else if (b >= nBins) b = nBins - 1;
    n[b]++;
    sum[b] += v;
    sumSq[b] += v * v;
    cells++;
  }
  const mean = new Float32Array(nBins).fill(Number.NaN);
  const se = new Float32Array(nBins).fill(Number.NaN);
  for (let b = 0; b < nBins; b++) {
    if (n[b] === 0) continue;
    const m = sum[b] / n[b];
    mean[b] = m;
    // Sample variance; a single cell has no spread to report.
    const variance = n[b] > 1 ? Math.max(0, (sumSq[b] - n[b] * m * m) / (n[b] - 1)) : 0;
    se[b] = Math.sqrt(variance / n[b]);
  }
  return { width, n, mean, se, cells };
};

export type Point = [number, number];

export interface ChartLabel {
  text: string;
  position: Point;
  // Degrees counter-clockwise on screen, already turned so the text reads upright.
  angle: number;
  anchor: 'start' | 'middle' | 'end';
  title?: boolean;
}

export interface GradientChart {
  // The chart's translucent backdrop.
  frame: Point[];
  // X axis (follows the path) and Y axis (at the path's start), with their ticks.
  axes: Point[][];
  ticks: Point[][];
  // The mean curve, split where bins are empty, and its ±1 SE band.
  curve: Point[][];
  band: Point[][];
  dots: Point[];
  labels: ChartLabel[];
  yRange: [number, number];
  // World-unit font size the label layer is drawn at.
  fontSize: number;
}

// Screen angle of a world direction (y down), flipped half a turn if it would
// read upside down. `flipped` says the text's reading direction is reversed.
export const readableAngle = (ux: number, uy: number): { angle: number; flipped: boolean } => {
  let angle = (Math.atan2(-uy, ux) * 180) / Math.PI;
  let flipped = false;
  if (angle > 90.001) {
    angle -= 180;
    flipped = true;
  } else if (angle < -90.001) {
    angle += 180;
    flipped = true;
  }
  return { angle, flipped };
};

export const formatTick = (v: number): string => {
  const a = Math.abs(v);
  if (a === 0) return '0';
  if (a >= 100) return v.toFixed(0);
  if (a >= 10) return v.toFixed(1).replace(/\.0$/, '');
  return Number(v.toPrecision(2)).toString();
};

// Places the chart for `bins` beside `path`: the X axis runs alongside the path
// just outside the band, values rise away from it, and the Y axis stands at the
// path's start. Bends offset the chart along mitred normals (limited, so a sharp
// bend can't throw them far), interpolated along each segment, so the curve stays
// continuous through a bend. Null for a path with no length.
export const buildGradientChart = ({
  path,
  halfWidth,
  bins,
  umPerUnit,
  side,
  gene,
}: {
  path: ArrayLike<number>;
  halfWidth: number;
  bins: GradientBins;
  umPerUnit: number;
  side: ChartSide;
  gene: string;
}): GradientChart | null => {
  const nPts = path.length / 2;
  if (nPts < 2) return null;
  const cum = cumulativeLengths(path);
  const length = cum[nPts - 1];
  if (!(length > 0)) return null;

  // Unit direction of each segment; a zero-length one borrows its neighbor's.
  const nSeg = nPts - 1;
  const dirs: Point[] = [];
  for (let k = 0; k < nSeg; k++) {
    const ex = path[2 * k + 2] - path[2 * k];
    const ey = path[2 * k + 3] - path[2 * k + 1];
    const l = Math.hypot(ex, ey);
    dirs.push(l > 0 ? [ex / l, ey / l] : [Number.NaN, Number.NaN]);
  }
  for (let k = 0; k < nSeg; k++) {
    if (Number.isNaN(dirs[k][0])) {
      const fill = dirs.find((d) => !Number.isNaN(d[0])) ?? [1, 0];
      dirs[k] = [...fill];
    }
  }
  // Right of the direction of travel on screen (y down) is (-uy, ux).
  const sign = side === 'right' ? 1 : -1;
  const segNormal = (k: number): Point => [-dirs[k][1] * sign, dirs[k][0] * sign];
  const vertexNormals: Point[] = [];
  // Per unit of offset, how far a bend that turns toward the chart pulls the
  // offset copy back along its two segments (tan of half the turn); 0 elsewhere.
  const retreat = new Float64Array(nPts);
  for (let i = 0; i < nPts; i++) {
    if (i === 0) vertexNormals.push(segNormal(0));
    else if (i === nPts - 1) vertexNormals.push(segNormal(nSeg - 1));
    else {
      const a = segNormal(i - 1);
      const b = segNormal(i);
      const mx = a[0] + b[0];
      const my = a[1] + b[1];
      const ml = Math.hypot(mx, my);
      if (ml < 1e-6) {
        vertexNormals.push(a); // a full reversal: no sensible miter
        retreat[i] = Infinity;
        continue;
      }
      // Miter length 1 / cos(half the turn), limited to 2.
      const cos = Math.max((mx / ml) * a[0] + (my / ml) * a[1], 0.5);
      vertexNormals.push([mx / ml / cos, my / ml / cos]);
      if (a[0] * dirs[i][0] + a[1] * dirs[i][1] > 0) retreat[i] = Math.sqrt(1 - cos * cos) / cos;
    }
  }
  // Past this offset the chart would fold over itself on the inside of a bend:
  // the two bends of some segment would pull back past each other.
  let foldAt = Infinity;
  for (let k = 0; k < nSeg; k++) {
    const pull = retreat[k] + retreat[k + 1];
    if (pull > 0) foldAt = Math.min(foldAt, (cum[k + 1] - cum[k]) / pull);
  }

  // The point `offset` out from the path, `s` along it.
  const at = (s: number, offset: number): Point => {
    let k = 0;
    while (k < nSeg - 1 && s > cum[k + 1]) k++;
    const segLen = cum[k + 1] - cum[k];
    const f = segLen > 0 ? Math.min(Math.max((s - cum[k]) / segLen, 0), 1) : 0;
    const x = path[2 * k] + (path[2 * k + 2] - path[2 * k]) * f;
    const y = path[2 * k + 1] + (path[2 * k + 3] - path[2 * k + 1]) * f;
    const nx = vertexNormals[k][0] + (vertexNormals[k + 1][0] - vertexNormals[k][0]) * f;
    const ny = vertexNormals[k][1] + (vertexNormals[k + 1][1] - vertexNormals[k][1]) * f;
    return [x + nx * offset, y + ny * offset];
  };
  const dirAt = (s: number): Point => {
    let k = 0;
    while (k < nSeg - 1 && s > cum[k + 1]) k++;
    return dirs[k];
  };
  // An offset copy of the path between two distances, through its bends.
  const offsetPath = (offset: number, from = 0, to = length): Point[] => {
    const out: Point[] = [at(from, offset)];
    for (let i = 1; i < nPts - 1; i++)
      if (cum[i] > from && cum[i] < to) out.push(at(cum[i], offset));
    out.push(at(to, offset));
    return out;
  };

  // Sized to the path, then shrunk (to no less than a tenth) to stay clear of a fold.
  const reach = length * (0.03 * 2.6 + 0.3 + 0.03 * 0.6);
  const scale = Math.min(1, Math.max(0.1, (foldAt * 0.9 - halfWidth) / reach));
  const fontSize = length * 0.03 * scale;
  const height = length * 0.3 * scale;
  const base = halfWidth + fontSize * 2.6;
  const top = base + height;

  // Y range: the means with their error bars, from zero for non-negative data.
  let lo = Infinity;
  let hi = -Infinity;
  for (let b = 0; b < bins.mean.length; b++) {
    const m = bins.mean[b];
    if (Number.isNaN(m)) continue;
    const e = bins.se[b] || 0;
    lo = Math.min(lo, m - e);
    hi = Math.max(hi, m + e);
  }
  if (lo === Infinity) {
    lo = 0;
    hi = 1;
  }
  lo = Math.min(lo, 0);
  if (!(hi > lo)) hi = lo + 1;
  const yOffset = (v: number) => base + Math.min(Math.max((v - lo) / (hi - lo), 0), 1) * height;

  const labels: ChartLabel[] = [];
  const ticks: Point[][] = [];
  const tickLen = fontSize * 0.4;

  // X axis: round µm steps along the path.
  const lengthUm = length * umPerUnit;
  const stepUm = niceScaleBarDistance(lengthUm / 5).distanceUm || lengthUm;
  const step = stepUm / umPerUnit;
  for (let k = 0; k * step <= length * (1 + 1e-9); k++) {
    const s = Math.min(k * step, length);
    ticks.push([at(s, base), at(s, base - tickLen)]);
    const [ux, uy] = dirAt(s);
    labels.push({
      text: formatTick(k * stepUm),
      position: at(s, base - fontSize * 1.1),
      angle: readableAngle(ux, uy).angle,
      anchor: 'middle',
    });
  }
  {
    const [ux, uy] = dirAt(length / 2);
    labels.push({
      text: 'Distance along line (µm)',
      position: at(length / 2, base - fontSize * 2.1),
      angle: readableAngle(ux, uy).angle,
      anchor: 'middle',
      title: true,
    });
  }

  // Y axis at the start, with ticks and labels pointing back past the start.
  const [u0x, u0y] = dirs[0];
  const back = (p: Point, d: number): Point => [p[0] - u0x * d, p[1] - u0y * d];
  const along = readableAngle(u0x, u0y);
  const yTicks = [lo, (lo + hi) / 2, hi];
  let widest = 0;
  for (const v of yTicks) {
    const p = at(0, yOffset(v));
    ticks.push([p, back(p, tickLen)]);
    const text = formatTick(v);
    widest = Math.max(widest, text.length);
    labels.push({
      text,
      position: back(p, fontSize * 1.1),
      angle: along.angle,
      // Text running against the path reads from its end, so it hangs the other way.
      anchor: along.flipped ? 'start' : 'end',
    });
  }
  {
    const n0 = vertexNormals[0];
    labels.push({
      text: `${gene} expression`,
      position: back(at(0, base + height / 2), fontSize * (1.1 + widest * 0.65 + 1.1)),
      angle: readableAngle(n0[0], n0[1]).angle,
      anchor: 'middle',
      title: true,
    });
  }

  // The curve and its error band, one run per stretch of non-empty bins.
  const curve: Point[][] = [];
  const band: Point[][] = [];
  const dots: Point[] = [];
  let run: number[] = [];
  const flush = () => {
    if (run.length === 0) return;
    const sAt = (b: number) => (b + 0.5) * bins.width;
    curve.push(run.map((b) => at(sAt(b), yOffset(bins.mean[b]))));
    const upper = run.map((b) => at(sAt(b), yOffset(bins.mean[b] + (bins.se[b] || 0))));
    const lower = run.map((b) => at(sAt(b), yOffset(bins.mean[b] - (bins.se[b] || 0))));
    if (run.length > 1) band.push([...upper, ...lower.reverse()]);
    run = [];
  };
  for (let b = 0; b < bins.mean.length; b++) {
    if (Number.isNaN(bins.mean[b])) flush();
    else {
      run.push(b);
      dots.push(at((b + 0.5) * bins.width, yOffset(bins.mean[b])));
    }
  }
  flush();

  const inner = offsetPath(halfWidth + fontSize * 0.3);
  const outer = offsetPath(top + fontSize * 0.6);
  return {
    frame: [...inner, ...outer.reverse()],
    axes: [offsetPath(base), [at(0, base), at(0, top)]],
    ticks,
    curve,
    band,
    dots,
    labels,
    yRange: [lo, hi],
    fontSize,
  };
};
