import { describe, expect, it } from 'vitest';
import { planShares, viewTotal, levelCounts } from './share';
import { fakeGene } from './testing';
import type { Box, GeneIndex } from './types';

const withId = (index: GeneIndex, gene: number): GeneIndex => ({ ...index, gene });

const P = 2_000;
const common = fakeGene(200_000, P, { seed: 1 });
const rare = fakeGene(20_000, P, { seed: 2 });
const indexes = [withId(common.index, 0), withId(rare.index, 1)];
const { extent } = common;
const whole: Box = [0, 0, 1000, 1000];

const drawn = (plan: { counts: number[] }, keep: number) =>
  plan.counts.reduce((a, b) => a + b, 0) * keep;

describe('planShares', () => {
  it('estimates a gene’s transcripts in view from its shallow levels', () => {
    const counts = levelCounts(whole, common.index, extent, 20_000);
    expect(counts.length).toBeLessThan(common.index.Dmax + 1);
    expect(viewTotal(counts, common.index)).toBeCloseTo(200_000, -2);
  });

  it('draws every gene at the same share of its transcripts, within the budget', () => {
    const budget = 20_000;
    const plans = planShares(whole, indexes, extent, budget);
    const a = plans.get(0)!;
    const b = plans.get(1)!;
    // 10x the transcripts, 10x the points, though both genes' level 0 is P rows.
    expect(a.target / b.target).toBeCloseTo(10, 0);
    expect(a.target + b.target).toBeCloseTo(budget, -1);
    // The rare gene's share is below its level 0, so it is thinned, not deepened.
    expect(b.D).toBe(0);
    for (const p of [a, b]) {
      const sum = p.counts.reduce((x, y) => x + y, 0);
      expect(sum).toBeGreaterThanOrEqual(p.target * (1 - 1e-9));
      expect(drawn(p, Math.min(1, p.target / sum))).toBeCloseTo(p.target, 0);
    }
  });

  it('draws everything when the budget covers every transcript in view', () => {
    const plans = planShares(whole, indexes, extent, 1e9);
    expect(plans.get(0)!.target).toBeCloseTo(200_000, -1);
    expect(plans.get(0)!.D).toBe(common.index.Dmax);
    expect(plans.get(1)!.D).toBe(rare.index.Dmax);
  });

  it('a zoomed-in view goes deeper for the same budget', () => {
    const budget = 20_000;
    const near: Box = [400, 400, 500, 500];
    const far = planShares(whole, indexes, extent, budget).get(0)!;
    const close = planShares(near, indexes, extent, budget).get(0)!;
    expect(close.D).toBeGreaterThan(far.D);
  });
});
