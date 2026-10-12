import { describe, it, expect } from 'vitest';
import { createCellScoreAccumulator, finiteRange, resolveScoreGenes } from './cellScores';

describe('createCellScoreAccumulator', () => {
  it('is the weighted mean of the added columns', () => {
    const acc = createCellScoreAccumulator(false);
    acc.add([1, 2, 3], 1);
    acc.add([3, 2, 1], 3);
    const { scoreValues, scoreRange } = acc.result();
    expect(Array.from(scoreValues)).toEqual([2.5, 2, 1.5]);
    expect(scoreRange).toEqual([1.5, 2.5]);
  });

  it('skips a NaN entry and its weight for that cell only', () => {
    const acc = createCellScoreAccumulator(false);
    acc.add([NaN, 4], 1);
    acc.add([2, 2], 1);
    expect(Array.from(acc.result().scoreValues)).toEqual([2, 3]);
  });

  it('leaves a cell with no finite contribution as NaN', () => {
    const acc = createCellScoreAccumulator(false);
    acc.add([NaN, 1], 1);
    const { scoreValues, scoreRange } = acc.result();
    expect(scoreValues[0]).toBeNaN();
    expect(scoreRange).toEqual([1, 1]);
  });

  it('z-scores each gene before averaging', () => {
    const acc = createCellScoreAccumulator(true);
    acc.add([0, 10], 1); // mean 5, std 5 -> [-1, 1]
    acc.add([100, 300], 1); // mean 200, std 100 -> [-1, 1]
    expect(Array.from(acc.result().scoreValues)).toEqual([-1, 1]);
  });

  it('a zero-variance gene contributes 0 under z-scoring', () => {
    const acc = createCellScoreAccumulator(true);
    acc.add([7, 7], 1);
    expect(Array.from(acc.result().scoreValues)).toEqual([0, 0]);
  });
});

describe('resolveScoreGenes', () => {
  it('drops unknown genes and defaults bad weights to 1', () => {
    const { resolved, missingGenes } = resolveScoreGenes(['A', 'B'], ['B', 'Z', 'A'], {
      B: 2,
      A: Number.NaN,
    });
    expect(resolved).toEqual([
      { col: 1, weight: 2 },
      { col: 0, weight: 1 },
    ]);
    expect(missingGenes).toEqual(['Z']);
  });
});

describe('finiteRange', () => {
  it('ignores non-finite values', () => {
    expect(finiteRange([NaN, 3, -1, Infinity])).toEqual([-1, 3]);
    expect(finiteRange([NaN])).toBeNull();
  });
});
