import { describe, it, expect } from 'vitest';
import type { TissueEntry, TissueSet } from '../config/types';
import {
  DEFAULT_TISSUE_PAGE_SIZE,
  MAX_TISSUE_PAGE_SIZE,
  buildTissueIndex,
  clampPage,
  emptyStateKind,
  filterTissueIndex,
  formatCellCount,
  matchesFilters,
  matchesTokens,
  metadataFilterOptions,
  pageCount,
  pageSlice,
  resolveTissuePageSize,
  resultSummary,
  tokenizeQuery,
  toMetadataValues,
} from './tissueFilter';

const makeEntry = (partial: Partial<TissueEntry> = {}): TissueEntry => ({
  majorLabel: 'Tissue',
  description: '',
  ...partial,
});

const makeSet = (entries: Record<string, Partial<TissueEntry>>): TissueSet =>
  Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, makeEntry(v)]));

// n rows whose labels are tissue-1..tissue-n, so a match can be pinned to one
// position deep in the list.
const makeIndex = (n: number, overrides: Record<number, Partial<TissueEntry>> = {}) =>
  buildTissueIndex(
    makeSet(
      Object.fromEntries(
        Array.from({ length: n }, (_, i) => [
          `t-${i + 1}`,
          { majorLabel: `tissue-${i + 1}`, ...(overrides[i + 1] ?? {}) },
        ]),
      ),
    ),
  );

const UUID = '73c431d2-458b-49a4-95fd-ad0c7b8797f7';

describe('toMetadataValues', () => {
  it('normalizes single values, lists and absent values to an array', () => {
    expect(toMetadataValues('Human')).toEqual(['Human']);
    expect(toMetadataValues(['Healthy', 'COVID'])).toEqual(['Healthy', 'COVID']);
    expect(toMetadataValues(undefined)).toEqual([]);
  });
});

describe('buildTissueIndex', () => {
  it('returns one row per manifest entry, in manifest order', () => {
    const index = buildTissueIndex(
      makeSet({ b: { majorLabel: 'Bee' }, a: { majorLabel: 'Ay' }, c: { majorLabel: 'Cee' } }),
    );
    expect(index.map((r) => r.uuid)).toEqual(['b', 'a', 'c']);
  });

  it('returns an empty list for a null or empty manifest', () => {
    expect(buildTissueIndex(null)).toEqual([]);
    expect(buildTissueIndex({})).toEqual([]);
  });

  it('folds the label, description and every metadata key and value into one haystack', () => {
    const [row] = buildTissueIndex(
      makeSet({
        a: {
          majorLabel: 'Healthy Donor 3',
          description: 'Left lobe, FFPE',
          filterableMetadata: { tissueType: 'Lymph Node', species: 'Human' },
        },
      }),
    );
    for (const term of ['healthy donor 3', 'ffpe', 'tissuetype', 'lymph node', 'human']) {
      expect(row.haystack).toContain(term);
    }
  });

  it('indexes the legacy tissueID alongside majorLabel, even when majorLabel is empty', () => {
    const [row] = buildTissueIndex(makeSet({ a: { majorLabel: '', tissueID: 'TIS-9' } }));
    expect(row.haystack).toContain('tis-9');
  });

  it('flattens list-valued metadata so every element is findable', () => {
    const [row] = buildTissueIndex(
      makeSet({ a: { filterableMetadata: { disease: ['Healthy', 'COVID'] } } }),
    );
    expect(matchesTokens(row, ['covid'])).toBe(true);
    expect(matchesTokens(row, ['healthy'])).toBe(true);
  });

  it('indexes the rendered cell-count chip text', () => {
    const [row] = buildTissueIndex(makeSet({ a: { nCells: '300' } }));
    expect(matchesTokens(row, ['300'])).toBe(true);
    expect(matchesTokens(row, ['300', 'cells'])).toBe(true);
    const [big] = buildTissueIndex(makeSet({ a: { nCells: '1.2M' } }));
    expect(matchesTokens(big, ['1.2m'])).toBe(true);
  });

  it('indexes a bare cell count as the shortened chip text', () => {
    const [row] = buildTissueIndex(makeSet({ a: { nCells: '170057' } }));
    expect(matchesTokens(row, ['170k', 'cells'])).toBe(true);
  });

  it('indexes sampleInfo labels and values, skipping rows with a falsy label', () => {
    const [row] = buildTissueIndex(
      makeSet({
        a: {
          sampleInfo: [
            { label: 'Seed', value: '202' },
            { label: '', value: 'orphan' },
          ],
        },
      }),
    );
    expect(matchesTokens(row, ['seed', '202'])).toBe(true);
    expect(row.haystack).not.toContain('orphan');
  });

  it('omits channels, obsColumnsToKeep and customColors', () => {
    const [row] = buildTissueIndex({
      a: {
        ...makeEntry(),
        channels: [{ label: 'DAPI', window: { min: 0, max: 13200 } }],
        // Fields the app reads elsewhere but that must not pollute search.
        obsColumnsToKeep: ['label_fine'],
        customColors: { cellType: { continuous: false, colors: { 'T cell': [150, 150, 150] } } },
      } as TissueEntry,
    });
    expect(matchesTokens(row, ['dapi'])).toBe(false);
    expect(matchesTokens(row, ['label_fine'])).toBe(false);
    expect(matchesTokens(row, ['150'])).toBe(false);
  });

  it('excludes metadata values equal to Unknown but keeps a lower-cased unknown', () => {
    const [hidden] = buildTissueIndex(
      makeSet({ a: { filterableMetadata: { species: 'Unknown' } } }),
    );
    // 'Unknown' is dropped, and with no surviving value the key is dropped too —
    // matching the chips, which never render it.
    expect(hidden.haystack).not.toContain('unknown');
    expect(hidden.haystack).not.toContain('species');

    const [kept] = buildTissueIndex(makeSet({ a: { filterableMetadata: { species: 'unknown' } } }));
    expect(matchesTokens(kept, ['unknown'])).toBe(true);
  });

  it('routes a UUID key to the id haystack and a human key into the text haystack', () => {
    const [random] = buildTissueIndex(makeSet({ [UUID]: {} }));
    expect(random.idHaystack).toBe(UUID);
    expect(random.haystack).not.toContain(UUID);

    const [human] = buildTissueIndex(makeSet({ 'TIS05392-001-008_R1': {} }));
    expect(human.idHaystack).toBe('');
    expect(human.haystack).toContain('tis05392-001-008_r1');
  });

  it('tolerates an entry with no optional fields', () => {
    // Nothing but the human-readable key survives, and nothing throws.
    const index = buildTissueIndex({ 'only-a-key': {} as TissueEntry });
    expect(index).toHaveLength(1);
    expect(index[0].haystack).toBe('only-a-key');
  });
});

describe('metadataFilterOptions', () => {
  it('collects unique values per key, with keys and values sorted', () => {
    expect(
      metadataFilterOptions(
        makeSet({
          a: { filterableMetadata: { species: 'Mouse', platform: 'Xenium' } },
          b: { filterableMetadata: { species: 'Human', platform: 'Xenium' } },
        }),
      ),
    ).toEqual({ platform: ['Xenium'], species: ['Human', 'Mouse'] });
  });

  it('drops falsy values and the literal Unknown', () => {
    expect(
      metadataFilterOptions(
        makeSet({
          a: { filterableMetadata: { species: 'Unknown', tissueType: '' } },
          b: { filterableMetadata: { species: 'Human' } },
        }),
      ),
    ).toEqual({ species: ['Human'] });
  });

  it('splits a list-valued metadata field into separate options', () => {
    expect(
      metadataFilterOptions(
        makeSet({ a: { filterableMetadata: { disease: ['COVID', 'Healthy'] } } }),
      ),
    ).toEqual({ disease: ['COVID', 'Healthy'] });
  });

  it('returns an empty object for a null manifest', () => {
    expect(metadataFilterOptions(null)).toEqual({});
  });

  it('is computed over the whole manifest, not the first page', () => {
    const set = makeSet(
      Object.fromEntries(
        Array.from({ length: 120 }, (_, i) => [
          `t-${i}`,
          { filterableMetadata: { species: i === 110 ? 'Axolotl' : 'Human' } },
        ]),
      ),
    );
    expect(metadataFilterOptions(set).species).toEqual(['Axolotl', 'Human']);
  });
});

describe('tokenizeQuery', () => {
  it('lowercases and splits on runs of whitespace', () => {
    expect(tokenizeQuery('  Lymph   NODE ')).toEqual(['lymph', 'node']);
    expect(tokenizeQuery('a b')).toEqual(['a', 'b']);
  });

  it('returns no tokens for a blank query', () => {
    for (const q of ['', '   ', '\t']) expect(tokenizeQuery(q)).toEqual([]);
  });
});

describe('matchesTokens', () => {
  const [row] = buildTissueIndex(
    makeSet({ [UUID]: { majorLabel: 'Lymph Node', description: 'Human donor' } }),
  );

  it('matches everything when there are no tokens', () => {
    expect(matchesTokens(row, [])).toBe(true);
  });

  it('requires every token to match, in any order', () => {
    expect(matchesTokens(row, ['node', 'lymph'])).toBe(true);
    expect(matchesTokens(row, ['lymph', 'node'])).toBe(true);
    expect(matchesTokens(row, ['lymph', 'spleen'])).toBe(false);
  });

  it('matches a UUID only from 8 characters up', () => {
    expect(matchesTokens(row, ['73c431d2'])).toBe(true);
    expect(matchesTokens(row, ['73c4'])).toBe(false);
  });

  it('treats regex metacharacters literally', () => {
    for (const t of ['.*', '(', '[a-z]']) expect(matchesTokens(row, [t])).toBe(false);
  });
});

describe('matchesFilters', () => {
  const entry = makeEntry({
    filterableMetadata: { species: 'Human', disease: ['Healthy', 'COVID'] },
  });

  it('returns true when no filters are active', () => {
    expect(matchesFilters(entry, {})).toBe(true);
  });

  it('requires all active filters to match', () => {
    expect(matchesFilters(entry, { species: 'Human', disease: 'COVID' })).toBe(true);
    expect(matchesFilters(entry, { species: 'Mouse', disease: 'COVID' })).toBe(false);
  });

  it('matches when any element of a list-valued field matches', () => {
    expect(matchesFilters(entry, { disease: 'Healthy' })).toBe(true);
  });

  it('excludes an entry missing the filtered key entirely', () => {
    expect(matchesFilters(makeEntry(), { species: 'Human' })).toBe(false);
  });
});

describe('filterTissueIndex', () => {
  const index = buildTissueIndex(
    makeSet({
      tonsil: { majorLabel: 'Synthetic Tonsil', filterableMetadata: { species: 'Human' } },
      spleen: { majorLabel: 'Synthetic Spleen', filterableMetadata: { species: 'Mouse' } },
    }),
  );

  it('returns the index itself, by reference, when nothing is active', () => {
    const result = filterTissueIndex(index, {}, '   ');
    expect(result.rows).toBe(index);
    expect(result.queryOnlyCount).toBe(2);
  });

  it('intersects the chips and the search', () => {
    expect(filterTissueIndex(index, { species: 'Human' }, 'spleen').rows).toEqual([]);
    expect(
      filterTissueIndex(index, { species: 'Mouse' }, 'spleen').rows.map((r) => r.uuid),
    ).toEqual(['spleen']);
  });

  it('counts search-only matches even when the chips exclude them', () => {
    const result = filterTissueIndex(index, { species: 'Human' }, 'spleen');
    expect(result.rows).toHaveLength(0);
    expect(result.queryOnlyCount).toBe(1);
  });

  it('reports every row as a search match for an empty query', () => {
    expect(filterTissueIndex(index, { species: 'Human' }, '').queryOnlyCount).toBe(index.length);
  });

  it('filters the whole set, not just the first page', () => {
    const big = makeIndex(120, { 100: { filterableMetadata: { species: 'Axolotl' } } });
    expect(filterTissueIndex(big, { species: 'Axolotl' }, '').rows.map((r) => r.uuid)).toEqual([
      't-100',
    ]);
  });

  it('searches the whole set, not just the first page', () => {
    const big = makeIndex(120, { 120: { description: 'needle' } });
    expect(filterTissueIndex(big, {}, 'needle').rows.map((r) => r.uuid)).toEqual(['t-120']);
  });
});

describe('pageCount', () => {
  it('is 1 for an empty result set', () => {
    expect(pageCount(0, 50)).toBe(1);
  });

  it('rounds a partial last page up', () => {
    for (const [matched, expected] of [
      [1, 1],
      [50, 1],
      [51, 2],
      [200, 4],
      [201, 5],
    ]) {
      expect(pageCount(matched, 50)).toBe(expected);
    }
  });
});

describe('clampPage', () => {
  it('pins an out-of-range page to the last page', () => {
    expect(clampPage(7, 60, 50)).toBe(2);
  });

  it('pins a page below 1, or a non-finite page, to 1', () => {
    for (const p of [Number.NaN, 0, -3]) expect(clampPage(p, 60, 50)).toBe(1);
    expect(clampPage(2.7, 200, 50)).toBe(2);
    expect(clampPage(Number.POSITIVE_INFINITY, 200, 50)).toBe(4);
  });
});

describe('pageSlice', () => {
  const rows = Array.from({ length: 60 }, (_, i) => i);

  it('returns the requested window', () => {
    expect(pageSlice(rows, 1, 50)).toEqual(rows.slice(0, 50));
    expect(pageSlice(rows, 2, 50)).toEqual(rows.slice(50));
  });

  it('returns nothing past the end', () => {
    expect(pageSlice(rows, 3, 50)).toEqual([]);
  });

  it('concatenating every page reproduces the input', () => {
    const all = Array.from({ length: 213 }, (_, i) => i);
    for (const size of [1, 7, 50]) {
      const pages = pageCount(all.length, size);
      const rebuilt = Array.from({ length: pages }, (_, i) => pageSlice(all, i + 1, size)).flat();
      expect(rebuilt).toEqual(all);
    }
  });

  it('a clamped page always yields a non-empty slice when there are matches', () => {
    for (const matched of [1, 49, 50, 51, 213]) {
      const matches = Array.from({ length: matched }, (_, i) => i);
      for (const desired of [1, 3, 99]) {
        expect(pageSlice(matches, clampPage(desired, matched, 50), 50).length).toBeGreaterThan(0);
      }
    }
  });
});

describe('resultSummary', () => {
  it('returns an empty string for an empty manifest', () => {
    expect(resultSummary(0, 0, 1, 50)).toBe('');
  });

  it('names the total when everything fits one page', () => {
    expect(resultSummary(2, 2, 1, 50)).toBe('2 tissues');
    expect(resultSummary(1, 1, 1, 50)).toBe('1 tissue');
  });

  it('names both counts when a filter narrows the set onto one page', () => {
    expect(resultSummary(1, 8, 1, 50)).toBe('1 of 8 tissues');
    expect(resultSummary(0, 8, 1, 50)).toBe('0 of 8 tissues');
  });

  it('shows the visible range across multiple pages', () => {
    expect(resultSummary(214, 214, 1, 50)).toBe('1–50 of 214 tissues');
    expect(resultSummary(60, 214, 2, 50)).toBe('51–60 of 60 matching tissues');
  });
});

describe('emptyStateKind', () => {
  it('returns none when anything matched', () => {
    expect(emptyStateKind(8, 3, 3, true, true)).toBe('none');
  });

  it('returns no-tissues for an empty manifest', () => {
    expect(emptyStateKind(0, 0, 0, false, false)).toBe('no-tissues');
  });

  it('blames the query when it matches nothing anywhere', () => {
    expect(emptyStateKind(8, 0, 0, true, true)).toBe('no-query-match');
  });

  it('blames the combination when each constraint has hits but the intersection does not', () => {
    expect(emptyStateKind(8, 0, 2, true, true)).toBe('no-combined-match');
  });

  it('blames the filters when only chips are active', () => {
    expect(emptyStateKind(8, 0, 8, false, true)).toBe('no-filter-match');
  });
});

describe('resolveTissuePageSize', () => {
  it('defaults when the param is absent', () => {
    expect(resolveTissuePageSize('')).toBe(DEFAULT_TISSUE_PAGE_SIZE);
  });

  it('accepts a positive integer', () => {
    expect(resolveTissuePageSize('?tissuePageSize=1')).toBe(1);
    expect(resolveTissuePageSize('?tissuePageSize=25')).toBe(25);
  });

  it('clamps above the maximum', () => {
    expect(resolveTissuePageSize('?tissuePageSize=500')).toBe(MAX_TISSUE_PAGE_SIZE);
  });

  it('falls back for anything that is not a positive integer', () => {
    for (const raw of ['', '0', '-5', '12.5', 'abc', 'Infinity']) {
      expect(resolveTissuePageSize(`?tissuePageSize=${raw}`)).toBe(DEFAULT_TISSUE_PAGE_SIZE);
    }
  });

  it('ignores an unrelated query string', () => {
    expect(resolveTissuePageSize('?share=abc')).toBe(DEFAULT_TISSUE_PAGE_SIZE);
  });
});

describe('formatCellCount', () => {
  it('shortens a bare count the way the prep scripts do', () => {
    expect(formatCellCount('5')).toBe('5');
    expect(formatCellCount('999')).toBe('999');
    expect(formatCellCount('1000')).toBe('1k');
    expect(formatCellCount('1500')).toBe('1.5k');
    expect(formatCellCount('12345')).toBe('12.3k');
    expect(formatCellCount('162254')).toBe('162.2k');
    expect(formatCellCount('170057')).toBe('170k');
    expect(formatCellCount('1000000')).toBe('1M');
    expect(formatCellCount('2500000')).toBe('2.5M');
  });

  it('leaves an already formatted or non-numeric value as written', () => {
    for (const v of ['120k', '1.2M', 'n/a', '300 cells']) expect(formatCellCount(v)).toBe(v);
  });
});
