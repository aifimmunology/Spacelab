import { describe, expect, it } from 'vitest';
import {
  MAX_CUSTOM_GROUPS,
  MAX_GENES_PER_GROUP,
  MAX_GROUP_NAME,
  customGroupsFromShare,
  customGroupsToShare,
  customToGeneGroups,
  groupKey,
  parseGeneGroups,
  parseGeneTokens,
  parseSharedGroups,
  resolveGeneGroups,
  saveCustomGroup,
} from './geneGroups';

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

describe('parseSharedGroups', () => {
  it('keeps order, trims and dedupes genes, and drops bad entries one by one', () => {
    expect(
      parseSharedGroups([
        ['B', ['CD19', 'cd19', ' MS4A1 ', 3, '']],
        ['1', ['CD4']],
        'junk',
        [4, ['CD4']],
        ['NoList', 'CD4'],
        ['Empty', []],
        [' ', ['CD3E']],
      ]),
    ).toEqual([
      ['B', ['CD19', 'MS4A1']],
      ['1', ['CD4']],
    ]);
  });

  it('returns nothing for a missing, malformed or empty list', () => {
    for (const raw of [undefined, null, 'x', {}, 4, []])
      expect(parseSharedGroups(raw)).toBeUndefined();
  });

  it('applies the name, group and gene caps', () => {
    const genes = Array.from({ length: MAX_GENES_PER_GROUP + 10 }, (_, i) => `G${i}`);
    const [first] = parseSharedGroups([['x'.repeat(MAX_GROUP_NAME + 20), genes]]) ?? [];
    expect(first[0]).toHaveLength(MAX_GROUP_NAME);
    expect(first[1]).toHaveLength(MAX_GENES_PER_GROUP);
    const many = Array.from({ length: MAX_CUSTOM_GROUPS + 5 }, (_, i) => [`g${i}`, ['A']]);
    expect(parseSharedGroups(many)).toHaveLength(MAX_CUSTOM_GROUPS);
  });
});

describe('custom groups', () => {
  it('round-trips through the share form with fresh ids', () => {
    const custom = customGroupsFromShare([
      ['Same', ['A']],
      ['Same', ['B', 'C']],
    ]);
    expect(new Set(custom.map((g) => g.id)).size).toBe(2);
    expect(customGroupsToShare(custom)).toEqual([
      ['Same', ['A']],
      ['Same', ['B', 'C']],
    ]);
  });

  it('lists as inactive groups keyed apart from manifest groups of the same name', () => {
    const [group] = customToGeneGroups([{ id: 'x1', name: 'T', genes: ['CD4'] }]);
    expect(group).toEqual({ id: 'x1', name: 'T', genes: ['CD4'], active: false });
    expect(groupKey(group)).not.toBe(groupKey({ name: 'T' }));
    expect(resolveGeneGroups([group], ['CD4'])[0].id).toBe('x1');
  });
});

describe('parseGeneTokens', () => {
  it('splits delimited and Python-style lists, ignoring quotes and repeats', () => {
    expect(parseGeneTokens(`['CD3E', "cd3e"]; CD4,\nCD8A (CD19)`)).toEqual([
      'CD3E',
      'CD4',
      'CD8A',
      'CD19',
    ]);
    expect(parseGeneTokens('  ')).toEqual([]);
  });
});

describe('saveCustomGroup', () => {
  const one = [{ id: 'a', name: 'A', genes: ['CD4'] }];

  it('appends a new group under the given id, trimming and capping the name', () => {
    expect(saveCustomGroup(one, null, '  B  ', ['CD8A'], 'b')).toEqual([
      ...one,
      { id: 'b', name: 'B', genes: ['CD8A'] },
    ]);
    const long = saveCustomGroup([], null, 'x'.repeat(MAX_GROUP_NAME + 5), ['G'], 'b');
    expect(long?.[0].name).toHaveLength(MAX_GROUP_NAME);
  });

  it('updates the group with that id in place, keeping the order', () => {
    const two = [...one, { id: 'b', name: 'B', genes: ['CD8A'] }];
    expect(saveCustomGroup(two, 'a', 'A2', ['CD3E'], 'unused')).toEqual([
      { id: 'a', name: 'A2', genes: ['CD3E'] },
      two[1],
    ]);
  });

  it('saves nothing, and says so with null, when there is nothing to save', () => {
    expect(saveCustomGroup(one, null, ' ', ['CD8A'], 'b')).toBeNull(); // no name
    expect(saveCustomGroup(one, null, 'B', [], 'b')).toBeNull(); // no genes
    expect(saveCustomGroup(one, 'gone', 'B', ['CD8A'], 'b')).toBeNull(); // edited group is gone
    const full = Array.from({ length: MAX_CUSTOM_GROUPS }, (_, i) => ({
      id: `g${i}`,
      name: `G${i}`,
      genes: ['A'],
    }));
    expect(saveCustomGroup(full, null, 'New', ['A'], 'n')).toBeNull(); // at the cap
    // At the cap, an existing group can still be edited.
    expect(saveCustomGroup(full, 'g0', 'Renamed', ['A'], 'n')?.[0].name).toBe('Renamed');
  });
});
