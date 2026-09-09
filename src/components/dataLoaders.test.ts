import { describe, expect, it } from 'vitest';

import {
  requireCellScoreResult,
  requirePositiveScoreWeights,
  planExpressionColumnGroups,
  type CellScoreResult,
} from '../workers/cellScores';

const scoreResult = (): CellScoreResult => ({
  scoreValues: new Float32Array([0.25, 0.75]),
  scoreRange: [0.25, 0.75],
  missingGenes: [],
});

describe('requireCellScoreResult', () => {
  it('does not settle before the underlying score calculation', async () => {
    let resolve!: (result: CellScoreResult) => void;
    const calculation = new Promise<CellScoreResult>((done) => {
      resolve = done;
    });
    let settled = false;
    const pending = requireCellScoreResult(calculation).finally(() => {
      settled = true;
    });

    await Promise.resolve();
    expect(settled).toBe(false);

    const result = scoreResult();
    resolve(result);
    await expect(pending).resolves.toBe(result);
  });

  it('preserves calculation failures for the action controller to report', async () => {
    const failure = new Error('cells/X request failed');
    await expect(requireCellScoreResult(Promise.reject(failure))).rejects.toBe(failure);
  });

  it('rejects a calculation that produced no per-cell values', async () => {
    await expect(
      requireCellScoreResult(
        Promise.resolve({
          scoreValues: new Float32Array(),
          scoreRange: [0, 1],
          missingGenes: ['GeneA', 'GeneB'],
        }),
      ),
    ).rejects.toThrow(/No per-cell values.*GeneA, GeneB/);
  });

  it('rejects a non-empty result with no finite score', async () => {
    await expect(
      requireCellScoreResult(
        Promise.resolve({
          scoreValues: new Float32Array([NaN, NaN]),
          scoreRange: [0, 1],
          missingGenes: [],
        }),
      ),
    ).rejects.toThrow(/No per-cell values/);
  });
});

describe('requirePositiveScoreWeights', () => {
  it('uses one for omitted weights and accepts positive finite overrides', () => {
    expect(() => requirePositiveScoreWeights({ GeneA: 0.25 })).not.toThrow();
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects non-positive or non-finite weight %s',
    (weight) => {
      expect(() => requirePositiveScoreWeights({ GeneA: weight })).toThrow(/greater than zero/);
    },
  );
});

describe('planExpressionColumnGroups', () => {
  it('coalesces selected columns by their physical gene chunk', () => {
    expect(planExpressionColumnGroups([6, 1, 4, 1], 12, 5)).toEqual([
      { start: 0, stop: 5, columns: [1, 4] },
      { start: 5, stop: 10, columns: [6] },
    ]);
  });

  it('rejects invalid storage metadata and column indices', () => {
    expect(() => planExpressionColumnGroups([0], 2, 0)).toThrow(/chunk width/);
    expect(() => planExpressionColumnGroups([2], 2, 1)).toThrow(/out of bounds/);
  });
});
