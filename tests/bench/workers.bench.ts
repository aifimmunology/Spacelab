import { bench, describe } from 'vitest';

import {
  type GeomCache,
  buildBinary,
  buildCellGroup,
  initGeometry,
  selectCellsInRing,
} from '../../src/workers/polygonsProcessing';
import { filterAndSampleTranscripts } from '../../src/workers/transcriptsProcessing';

// The worker hot paths at the scale the app is built for (CLAUDE.md): a 1M-cell
// tissue and a gene with millions of transcripts. CI runs these on the PR and its
// base and reports the change (scripts/bench-compare.ts). Inputs are seeded so
// every run measures the same work.

const N_CELLS = 1_000_000;
const VERTS = 13; // per polygon, closed ring, as the polygon store pads them
const OFFSET = VERTS * 2;
const SIDE = 20_000; // tissue extent, world units

// Deterministic [0, 1) source; a fresh one per use, so every iteration does the
// same work however many iterations vitest runs.
const seeded = (seed: number) => {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
};
const rng = seeded(42);

// Small round cells scattered over the tissue.
const coords = new Float32Array(N_CELLS * OFFSET);
for (let i = 0; i < N_CELLS; i++) {
  const cx = rng() * SIDE;
  const cy = rng() * SIDE;
  for (let v = 0; v < VERTS; v++) {
    const a = ((v % (VERTS - 1)) / (VERTS - 1)) * Math.PI * 2;
    coords[i * OFFSET + v * 2] = cx + Math.cos(a) * 6;
    coords[i * OFFSET + v * 2 + 1] = cy + Math.sin(a) * 6;
  }
}

const cache: GeomCache = initGeometry('bench', coords, OFFSET);

// 20 categories, as a typical cell-type annotation.
const groupsByKey: Record<string, number[]> = {};
for (let k = 0; k < 20; k++) groupsByKey[String(k)] = [];
for (let i = 0; i < N_CELLS; i++) groupsByKey[String(i % 20)].push(i);
const groups = buildCellGroup(groupsByKey, N_CELLS);

// A lasso covering ~4% of the tissue: a 40-point circle.
const ring: number[] = [];
for (let k = 0; k < 40; k++) {
  const a = (k / 40) * Math.PI * 2;
  ring.push(SIDE / 2 + Math.cos(a) * SIDE * 0.11, SIDE / 2 + Math.sin(a) * SIDE * 0.11);
}

// A zoomed-in view of ~6% of the tissue, as a pan/zoom rebuild sees.
const view: [number, number, number, number] = [5000, 5000, 10_000, 10_000];

const N_POINTS = 5_000_000;
const posData = new Float32Array(N_POINTS * 2).map(() => rng() * SIDE);
const qData = new Float32Array(N_POINTS).map(() => rng() * 40);

describe('cells (1M)', () => {
  bench('initGeometry: centers + culling grid', () => {
    initGeometry('bench', coords, OFFSET);
  });

  bench('selectCellsInRing: lasso', () => {
    selectCellsInRing(cache, ring, groups);
  });

  bench('buildBinary: outlines in view, 20 groups', () => {
    buildBinary(cache, groups, [OFFSET, 2], view, false);
  });

  // Triangulations are cached per cell after the first build, so this measures
  // the rebuild a pan/zoom triggers, not the one-time earcut.
  bench('buildBinary: filled in view, cached triangles', () => {
    buildBinary(cache, groups, [OFFSET, 2], view, true);
  });
});

describe('transcripts (5M points)', () => {
  bench('filterAndSampleTranscripts: q-filter + 800k reservoir', () => {
    filterAndSampleTranscripts({
      posData,
      qData,
      totalPoints: N_POINTS,
      transcriptQualityScoreThreshold: 20,
      maxPointsPerTranscript: 800_000,
      omeTiffScaleFactor: 1,
      rng: seeded(7),
    });
  });
});
