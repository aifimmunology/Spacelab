// Expression gradients: a gene's per-cell expression along a drawn path, binned by
// distance and drawn as a chart beside the path, in world space. Pure geometry
// and binning, kept free of deck.gl so it can be unit-tested.
//
// World space here is the tissue's (image pixels, y down). A path is a flat
// [x0, y0, x1, y1, ...] array of 2 to MAX_PATH_POINTS points.

import type { ExpressionMatrixLayout } from '../components/dataLoaders';
import { niceScaleBarDistance } from './functions';

export const MAX_PATH_POINTS = 5;
export const MAX_WIDTH_UM = 500;
export const MIN_BIN_UM = 2;
export const MAX_BIN_UM = 250;
// Bins are this many µm by default, a few cells across.
export const DEFAULT_BIN_UM = 25;
// A very long path at a small bin size would draw a dense, unreadable curve.
const MAX_BINS = 400;

export type ChartSide = 'left' | 'right';
export type CategoryStyle = 'stacked' | 'lines';

// Why the gene chart can't be drawn for this tissue, or null if it can (or the
// matrix is still being checked). Genes come from the Transcripts layer and their
// values from the per-cell count matrix, read one gene at a time.
export const geneUnavailableReason = (
  transcriptsAvailable: boolean,
  layout: ExpressionMatrixLayout | undefined,
): string | null => {
  if (!transcriptsAvailable)
    return 'Gene charts need genes from the Transcripts layer, which this data set does not have.';
  if (layout === undefined || layout === 'dense' || layout === 'csc') return null;
  if (layout === null)
    return 'Gene charts need a per-cell count matrix, which this data set does not have.';
  return `Gene charts need a dense or CSC count matrix; this data set's is ${layout === 'csr' ? 'CSR' : layout}.`;
};

// The band's half width in world units, from its full width in µm.
export const halfWidthWorld = (widthUm: number, umPerUnit: number): number => {
  const width = Math.min(widthUm, MAX_WIDTH_UM) / umPerUnit;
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

// The band's outline as a closed ring of [x, y] points, matching the cells the
// band takes (selectCellsAlongPath): square across the two ends, rounded on the
// outside of each bend, and mitred on the inside. Empty for a path with no length.
export const bandOutline = (path: ArrayLike<number>, halfWidth: number): [number, number][] => {
  const pts: [number, number][] = [];
  for (let i = 0; i + 1 < path.length; i += 2) {
    const last = pts[pts.length - 1];
    // Repeated points have no direction; drop them.
    if (!last || last[0] !== path[i] || last[1] !== path[i + 1]) pts.push([path[i], path[i + 1]]);
  }
  if (pts.length < 2 || !(halfWidth > 0)) return [];
  const dirs = pts.slice(1).map(([x, y], k) => {
    const l = Math.hypot(x - pts[k][0], y - pts[k][1]);
    return [(x - pts[k][0]) / l, (y - pts[k][1]) / l] as const;
  });
  // One side of the band, start to end: `s` = 1 or -1 picks the side.
  const side = (s: number): [number, number][] => {
    const normal = (k: number) => [-dirs[k][1] * s, dirs[k][0] * s] as const;
    const off = (p: [number, number], n: readonly [number, number]): [number, number] => [
      p[0] + n[0] * halfWidth,
      p[1] + n[1] * halfWidth,
    ];
    const out: [number, number][] = [off(pts[0], normal(0))];
    for (let i = 1; i < pts.length - 1; i++) {
      const a = normal(i - 1);
      const b = normal(i);
      const cross = dirs[i - 1][0] * dirs[i][1] - dirs[i - 1][1] * dirs[i][0];
      const dot = a[0] * b[0] + a[1] * b[1];
      if (s * cross < 0) {
        // Outside of the bend: an arc around the vertex, in steps of at most 15°.
        const from = Math.atan2(a[1], a[0]);
        let sweep = Math.atan2(b[1], b[0]) - from;
        if (sweep > Math.PI) sweep -= 2 * Math.PI;
        else if (sweep < -Math.PI) sweep += 2 * Math.PI;
        const steps = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 12)));
        for (let j = 0; j <= steps; j++) {
          const t = from + (sweep * j) / steps;
          out.push(off(pts[i], [Math.cos(t), Math.sin(t)]));
        }
      } else if (dot > -0.9) {
        // Inside: where the two offset edges meet.
        const m = 1 / (1 + dot);
        out.push(off(pts[i], [(a[0] + b[0]) * m, (a[1] + b[1]) * m]));
      } else {
        // Nearly a U-turn: the meeting point would fly off; keep both edges' ends.
        out.push(off(pts[i], a), off(pts[i], b));
      }
    }
    out.push(off(pts[pts.length - 1], normal(dirs.length - 1)));
    return out;
  };
  const ring = [...side(1), ...side(-1).reverse()];
  ring.push(ring[0]);
  return ring;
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

// How many bins a path of `length` gets at `binWorld` per bin, and their width.
const binLayout = (length: number, binWorld: number): { nBins: number; width: number } => {
  const nBins = Math.max(1, Math.min(MAX_BINS, Math.ceil(length / binWorld) || 1));
  return { nBins, width: length > 0 ? length / nBins : 1 };
};

const binOf = (distance: number, width: number, nBins: number): number => {
  const b = Math.floor(distance / width);
  return b < 0 ? 0 : b >= nBins ? nBins - 1 : b;
};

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
  const { nBins, width } = binLayout(length, binWorld);
  const n = new Uint32Array(nBins);
  const sum = new Float64Array(nBins);
  const sumSq = new Float64Array(nBins);
  let cells = 0;
  for (let k = 0; k < indices.length; k++) {
    const v = values[indices[k]];
    if (!Number.isFinite(v)) continue;
    const b = binOf(distances[k], width, nBins);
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

export interface CategoryBins {
  // Bin width in world units, as in GradientBins.
  width: number;
  // Cells per bin, every one of them, labeled or not.
  n: Uint32Array;
  // Cells per (bin, slot), row-major: counts[b * slots + c]. Slots are the
  // categories by code, then one last slot for cells with no label.
  counts: Uint32Array;
  slots: number;
  cells: number;
}

// Cells of each category per distance bin. `cellCodes` gives every cell's
// category code, or -1 for none; unlabeled cells are counted in the last slot,
// so a bin's slots always add up to its cells.
export const categoryBins = (
  indices: Uint32Array,
  distances: Float32Array,
  cellCodes: Int32Array,
  nCats: number,
  length: number,
  binWorld: number,
): CategoryBins => {
  const { nBins, width } = binLayout(length, binWorld);
  const slots = nCats + 1;
  const n = new Uint32Array(nBins);
  const counts = new Uint32Array(nBins * slots);
  for (let k = 0; k < indices.length; k++) {
    const code = cellCodes[indices[k]];
    const slot = code >= 0 && code < nCats ? code : nCats;
    const b = binOf(distances[k], width, nBins);
    n[b]++;
    counts[b * slots + slot]++;
  }
  return { width, n, counts, slots, cells: indices.length };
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

// The parts of a chart every series shares: backdrop, axes, ticks and labels.
export interface ChartFrame {
  // The chart's translucent backdrop.
  frame: Point[];
  // X axis (follows the path) and Y axis (at the path's start), with their ticks.
  axes: Point[][];
  ticks: Point[][];
  // Thin lines across the band and the chart at each bin edge.
  grid: Point[][];
  labels: ChartLabel[];
  yRange: [number, number];
  // World-unit font size the label layer is drawn at.
  fontSize: number;
  // World position of `value` (clamped to the Y range) at distance `s` along the path.
  place: (s: number, value: number) => Point;
}

export interface GradientChart extends ChartFrame {
  // The mean curve, split where bins are empty, and its ±1 SE band.
  curve: Point[][];
  band: Point[][];
  dots: Point[];
}

// A shape drawn in one category's color; `slot` indexes CategoryBins' slots.
export interface SlotShape {
  slot: number;
  points: Point[];
}

export interface CategoryChart extends ChartFrame {
  // Stacked style: one polygon per category per stretch of non-empty bins.
  areas: SlotShape[];
  // Lines style: one path per category per stretch, and a dot per bin.
  lines: SlotShape[];
  dots: { slot: number; position: Point }[];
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

// Places a chart beside `path`: the X axis runs alongside the path just
// outside the band, values rise away from it, and the Y axis stands at the
// path's start. Bends offset the chart along mitred normals (limited, so a sharp
// bend can't throw them far), interpolated along each segment, so a curve stays
// continuous through a bend. Null for a path with no length.
export const buildChartFrame = ({
  path,
  halfWidth,
  umPerUnit,
  side,
  yRange,
  yTicks,
  yTitle,
  formatY = formatTick,
  gridStep = 0,
  bandLabel,
}: {
  path: ArrayLike<number>;
  halfWidth: number;
  umPerUnit: number;
  side: ChartSide;
  yRange: [number, number];
  yTicks?: number[];
  yTitle: string;
  formatY?: (v: number) => string;
  // Distance between grid lines (the bin width); 0 for none.
  gridStep?: number;
  // The band's own Y axis label (its width), across the band at the path's start.
  bandLabel?: string;
}): ChartFrame | null => {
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

  const [lo, hi] = yRange;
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
  let widest = 0;
  for (const v of yTicks ?? [lo, (lo + hi) / 2, hi]) {
    const p = at(0, yOffset(v));
    ticks.push([p, back(p, tickLen)]);
    const text = formatY(v);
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
      text: yTitle,
      position: back(at(0, base + height / 2), fontSize * (1.1 + widest * 0.65 + 1.1)),
      angle: readableAngle(n0[0], n0[1]).angle,
      anchor: 'middle',
      title: true,
    });
  }

  // The band as a plot of its own: an axis across it at the start, labelled with its width.
  const axes: Point[][] = [offsetPath(base), [at(0, base), at(0, top)]];
  if (bandLabel && halfWidth > 0) {
    const lo = at(0, -halfWidth);
    const hi = at(0, halfWidth);
    axes.push([lo, hi]);
    ticks.push([lo, back(lo, tickLen)], [hi, back(hi, tickLen)]);
    const n0 = vertexNormals[0];
    labels.push({
      text: bandLabel,
      position: back(at(0, 0), fontSize * 1.1),
      angle: readableAngle(n0[0], n0[1]).angle,
      anchor: 'middle',
      title: true,
    });
  }

  // Bin edges, across the band and across the chart (not the tick labels between them).
  // In the band an edge runs straight across its segment, as the cells are binned; in
  // the chart it follows the chart's own bends, to line up with the curve.
  const grid: Point[][] = [];
  if (gridStep > 0 && length / gridStep <= 1000) {
    for (let k = 1; k * gridStep < length * (1 - 1e-9); k++) {
      const sk = k * gridStep;
      const [px, py] = at(sk, 0);
      const [ux, uy] = dirAt(sk);
      grid.push(
        [
          [px + uy * halfWidth, py - ux * halfWidth],
          [px - uy * halfWidth, py + ux * halfWidth],
        ],
        [at(sk, base), at(sk, top)],
      );
    }
  }

  const inner = offsetPath(halfWidth + fontSize * 0.3);
  const outer = offsetPath(top + fontSize * 0.6);
  return {
    frame: [...inner, ...outer.reverse()],
    axes,
    ticks,
    grid,
    labels,
    yRange: [lo, hi],
    fontSize,
    place: (s, value) => at(s, yOffset(value)),
  };
};

// Stretches of consecutive bins that `has` holds for.
const binRuns = (nBins: number, has: (b: number) => boolean): number[][] => {
  const runs: number[][] = [];
  let run: number[] = [];
  for (let b = 0; b < nBins; b++) {
    if (has(b)) run.push(b);
    else if (run.length > 0) {
      runs.push(run);
      run = [];
    }
  }
  if (run.length > 0) runs.push(run);
  return runs;
};

// Y range of mean ± SE, from zero for non-negative data.
const meanRange = (bins: GradientBins): [number, number] => {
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
  return [lo, hi];
};

// The mean of a per-cell value (a gene's expression, or a continuous
// annotation) charted beside `path`, with its ±1 SE band.
export const buildGradientChart = ({
  path,
  halfWidth,
  bins,
  umPerUnit,
  side,
  gene,
  yTitle = `${gene} expression`,
  grid = false,
  bandLabel,
}: {
  path: ArrayLike<number>;
  halfWidth: number;
  bins: GradientBins;
  umPerUnit: number;
  side: ChartSide;
  gene: string;
  yTitle?: string;
  grid?: boolean;
  bandLabel?: string;
}): GradientChart | null => {
  const frame = buildChartFrame({
    path,
    halfWidth,
    umPerUnit,
    side,
    yRange: meanRange(bins),
    yTitle,
    gridStep: grid ? bins.width : 0,
    bandLabel,
  });
  if (!frame) return null;
  const { place } = frame;
  const sAt = (b: number) => (b + 0.5) * bins.width;
  const curve: Point[][] = [];
  const band: Point[][] = [];
  const dots: Point[] = [];
  for (const run of binRuns(bins.mean.length, (b) => !Number.isNaN(bins.mean[b]))) {
    curve.push(run.map((b) => place(sAt(b), bins.mean[b])));
    const upper = run.map((b) => place(sAt(b), bins.mean[b] + (bins.se[b] || 0)));
    const lower = run.map((b) => place(sAt(b), bins.mean[b] - (bins.se[b] || 0)));
    if (run.length > 1) band.push([...upper, ...lower.reverse()]);
    for (const b of run) dots.push(place(sAt(b), bins.mean[b]));
  }
  return { ...frame, curve, band, dots };
};

const formatPercent = (v: number): string => `${formatTick(v * 100)}%`;

// Each category's share of the band's cells per bin, charted beside `path`.
// `order` lists the slots to draw, bottom of the stack first; the others are
// left out. Stacked areas fill each bin to 100% of its cells (so every slot
// should be in `order`), reaching out to the bin edges at each end of a stretch
// so even a single bin shows. Lines plot each share on a scale up to the
// largest one. `shown` draws just those slots (null: all of them), where and at the
// scale they would be drawn among the others, so hiding some doesn't move the rest.
export const buildCategoryChart = ({
  path,
  halfWidth,
  bins,
  order,
  style,
  umPerUnit,
  side,
  title,
  shown = null,
  grid = false,
  bandLabel,
}: {
  path: ArrayLike<number>;
  halfWidth: number;
  bins: CategoryBins;
  order: number[];
  style: CategoryStyle;
  umPerUnit: number;
  side: ChartSide;
  title: string;
  shown?: ReadonlySet<number> | null;
  grid?: boolean;
  bandLabel?: string;
}): CategoryChart | null => {
  const drawn = (slot: number) => shown === null || shown.has(slot);
  const { n, counts, slots, width } = bins;
  const nBins = n.length;
  const share = (b: number, slot: number) => counts[b * slots + slot] / n[b];
  let top = 1;
  if (style === 'lines') {
    top = 0;
    for (let b = 0; b < nBins; b++) {
      if (n[b] === 0) continue;
      for (const slot of order) top = Math.max(top, share(b, slot));
    }
    if (!(top > 0)) top = 1;
  }
  const frame = buildChartFrame({
    path,
    halfWidth,
    umPerUnit,
    side,
    yRange: [0, top],
    yTitle: `${title} (% of cells)`,
    formatY: formatPercent,
    gridStep: grid ? width : 0,
    bandLabel,
  });
  if (!frame) return null;
  const { place } = frame;
  const runs = binRuns(nBins, (b) => n[b] > 0);
  const areas: SlotShape[] = [];
  const lines: SlotShape[] = [];
  const dots: { slot: number; position: Point }[] = [];

  if (style === 'stacked') {
    for (const run of runs) {
      // Distances along the stretch: its first edge, each bin's center, its last
      // edge; the edges take the shares of the bins beside them.
      const first = run[0];
      const last = run[run.length - 1];
      const stops: [number, number][] = [
        [first * width, first],
        ...run.map((b): [number, number] => [(b + 0.5) * width, b]),
        [(last + 1) * width, last],
      ];
      const below = new Float64Array(stops.length);
      for (const slot of order) {
        let any = false;
        for (const b of run) if (counts[b * slots + slot] > 0) any = true;
        const lower = stops.map(([s], i) => place(s, below[i]));
        for (let i = 0; i < stops.length; i++) below[i] += share(stops[i][1], slot);
        if (!any || !drawn(slot)) continue;
        const upper = stops.map(([s], i) => place(s, below[i]));
        areas.push({ slot, points: [...upper, ...lower.reverse()] });
      }
    }
  } else {
    for (const run of runs) {
      for (const slot of order) {
        if (!drawn(slot)) continue;
        const points = run.map((b) => place((b + 0.5) * width, share(b, slot)));
        if (points.length > 1) lines.push({ slot, points });
        for (let i = 0; i < run.length; i++) dots.push({ slot, position: points[i] });
      }
    }
  }
  return { ...frame, areas, lines, dots };
};
