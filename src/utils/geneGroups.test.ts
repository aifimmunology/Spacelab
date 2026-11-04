import { describe, expect, it } from 'vitest';
import { parseGeneGroups, resolveGeneGroups } from './geneGroups';

describe('parseGeneGroups', () => {
  it('keeps manifest order and drops malformed pieces', () => {
    expect(
      parseGeneGroups({
        B: ['CD19', 'cd19', ' MS4A1 ', 3, ''],
        A: { genes: ['CD4'], active: true },
        Loose: { genes: ['CD8A'], active: 'yes' },
        NoGenes: { active: true },
        Empty: [],
        NotAList: 'CD8A',
        ' ': ['CD3E'],
      }),
    ).toEqual([
      { name: 'B', genes: ['CD19', 'MS4A1'], active: false },
      { name: 'A', genes: ['CD4'], active: true },
      { name: 'Loose', genes: ['CD8A'], active: false },
    ]);
  });

  it('returns no groups for a missing or non-object value', () => {
    for (const raw of [undefined, null, 'x', ['CD4'], 4]) expect(parseGeneGroups(raw)).toEqual([]);
  });
});

describe('resolveGeneGroups', () => {
  it('matches case-insensitively and counts genes missing from the panel', () => {
    const [g] = resolveGeneGroups(
      [{ name: 'T', genes: ['cd4', 'CD8A', 'NOPE'], active: true }],
      ['CD3E', 'CD4', 'CD8A'],
    );
    expect(g.genes).toEqual([
      { label: 'CD4', value: 1 },
      { label: 'CD8A', value: 2 },
    ]);
    expect(g.missing).toBe(1);
  });
});
