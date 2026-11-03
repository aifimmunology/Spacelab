// Search, chip-filtering and pagination for the tissue landing page.
//
// Kept pure and DOM-free so it can be unit tested under vitest's node
// environment (components can't be — there is no jsdom in this repo).
//
// The pipeline is: buildTissueIndex(manifest) once → filterTissueIndex over the
// WHOLE index → clampPage → pageSlice. Slicing last is what makes the chips and
// the search box apply to the entire tissue set rather than the visible page.

import type { TissueEntry, TissueSet } from '../config/types';

export const DEFAULT_TISSUE_PAGE_SIZE = 15;
export const MAX_TISSUE_PAGE_SIZE = 50;
export const TISSUE_PAGE_SIZE_PARAM = 'tissuePageSize';

// A dataset key is only worth searching as text when a human named it
// (TIS05392-001-008_R1, CellDIVE_MS00001410_R0). A random v4 UUID is matched
// separately, and only from this many characters, so short hex fragments like
// "ad" don't collide across hundreds of keys.
const MIN_ID_TOKEN_LENGTH = 8;

// A manifest nCells as the card shows it. A bare count ("170057", as older
// prep_spatialdata.py runs wrote) is shortened the way the prep scripts format
// it (xenium_utils.format_cell_count: one decimal, truncated: 170k, 162.2k,
// 1.2M); anything else ("120k", "n/a") is shown as written.
export const formatCellCount = (nCells: string): string => {
  if (!/^\d+$/.test(nCells)) return nCells;
  const n = Number(nCells);
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${Math.floor(n / 100) / 10}k`;
  return `${Math.floor(n / 100_000) / 10}M`;
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Normalize a metadata value to an array so single values and lists are
// handled uniformly.
export const toMetadataValues = (val: string | string[] | undefined): string[] =>
  val == null ? [] : Array.isArray(val) ? val : [val];

export interface TissueIndexRow {
  uuid: string;
  entry: TissueEntry;
  // Lowercased, space-joined searchable text for this tissue.
  haystack: string;
  // Lowercased uuid, only when the key is UUID-shaped; '' otherwise.
  idHaystack: string;
}

/**
 * Build the searchable index, one row per manifest entry, in manifest order —
 * pagination depends on a stable order, so this never sorts.
 *
 * Only curated fields go into the haystack. A JSON.stringify of the entry would
 * be ~10x larger and would match on structure rather than content: against the
 * real 8-tissue manifest, "label", "cell" and "0" each hit every tissue via
 * customColors/channels keys and RGB triples.
 */
export function buildTissueIndex(tissues: TissueSet | null): TissueIndexRow[] {
  if (!tissues) return [];

  return Object.entries(tissues).map(([uuid, entry]) => {
    const parts: string[] = [];
    const push = (val: string | undefined) => {
      if (val) parts.push(val);
    };

    // Both headings: the card renders `majorLabel ?? tissueID`, and `??` does not
    // fall back on '', so an empty majorLabel leaves tissueID unrendered. Indexing
    // both keeps search from inheriting that.
    push(entry.majorLabel);
    push(entry.tissueID);
    if (!UUID_RE.test(uuid)) push(uuid);
    push(entry.description);

    for (const [key, val] of Object.entries(entry.filterableMetadata ?? {})) {
      const vals = toMetadataValues(val).filter((v) => v && v !== 'Unknown');
      // Index the key too, so "tissue type" finds tissueType under token-AND
      // without any camelCase splitting — and so the manifest's `tissue` (mouse)
      // vs `tissueType` (human) split still answers one query.
      if (vals.length > 0) {
        push(key);
        for (const v of vals) push(v);
      }
    }

    // The rendered chip text, so "300", "1.2M" and "300 cells" all match from one
    // push. Unlike 'Unknown', an "n/a" cell count is really shown on the card.
    if (entry.nCells) push(`${formatCellCount(entry.nCells)} Cells`);

    for (const row of entry.sampleInfo ?? []) {
      // Rows without a label are skipped by Info.tsx too.
      if (!row?.label) continue;
      push(row.label);
      push(String(row.value ?? ''));
    }

    return {
      uuid,
      entry,
      haystack: parts.join(' ').toLowerCase(),
      idHaystack: UUID_RE.test(uuid) ? uuid.toLowerCase() : '',
    };
  });
}

/**
 * Unique filterable-metadata values per key, both sorted — the sidebar chips.
 * Reads the whole manifest, never a page.
 */
export function metadataFilterOptions(tissues: TissueSet | null): Record<string, string[]> {
  if (!tissues) return {};
  const options: Record<string, Set<string>> = {};

  for (const tissue of Object.values(tissues)) {
    for (const [key, val] of Object.entries(tissue.filterableMetadata ?? {})) {
      for (const v of toMetadataValues(val)) {
        if (!v || v === 'Unknown') continue;
        if (!options[key]) options[key] = new Set();
        options[key].add(v);
      }
    }
  }

  const sorted: Record<string, string[]> = {};
  for (const key of Object.keys(options).sort()) {
    sorted[key] = Array.from(options[key]).sort();
  }
  return sorted;
}

export function tokenizeQuery(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/**
 * Token-AND over the haystack: every whitespace-separated token must appear
 * somewhere, in any order, so "node lymph" finds "Lymph Node". Plain
 * String.includes — no RegExp is built, so `.*` and `(` are literal and can't
 * throw mid-typing.
 */
export function matchesTokens(row: TissueIndexRow, tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  return tokens.every(
    (t) =>
      row.haystack.includes(t) || (t.length >= MIN_ID_TOKEN_LENGTH && row.idHaystack.includes(t)),
  );
}

/** AND across filter keys, OR within a list-valued field. */
export function matchesFilters(entry: TissueEntry, activeFilters: Record<string, string>): boolean {
  return Object.keys(activeFilters).every((key) =>
    toMetadataValues(entry.filterableMetadata?.[key]).includes(activeFilters[key]),
  );
}

export interface TissueFilterResult {
  rows: TissueIndexRow[];
  // How many rows the SEARCH alone matches, ignoring the chips. Lets the empty
  // state say which of the two constraints is the one with no hits.
  queryOnlyCount: number;
}

/**
 * Apply the chips and the search term to the whole index in one pass.
 * `rows` is returned by reference when nothing is active — treat it as read-only.
 */
export function filterTissueIndex(
  index: TissueIndexRow[],
  activeFilters: Record<string, string>,
  query: string,
): TissueFilterResult {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0 && Object.keys(activeFilters).length === 0) {
    return { rows: index, queryOnlyCount: index.length };
  }

  const rows: TissueIndexRow[] = [];
  let queryOnlyCount = 0;
  for (const row of index) {
    const q = matchesTokens(row, tokens);
    if (q) queryOnlyCount += 1;
    if (q && matchesFilters(row.entry, activeFilters)) rows.push(row);
  }
  return { rows, queryOnlyCount };
}

const normalizeSize = (pageSize: number): number => Math.max(1, Math.floor(pageSize) || 1);

/** Always >= 1, so the UI can never read "Page 1 of 0". */
export function pageCount(matched: number, pageSize: number): number {
  return Math.max(1, Math.ceil(matched / normalizeSize(pageSize)));
}

/** Pin a desired page into [1, pageCount]. NaN, 0 and negatives land on 1. */
export function clampPage(page: number, matched: number, pageSize: number): number {
  const last = pageCount(matched, pageSize);
  return Math.min(Math.max(Math.floor(page) || 1, 1), last);
}

/**
 * The half-open window [(page-1)*size, page*size). Deliberately does NOT clamp —
 * clampPage decides which page, this slices it. Composing the two is non-empty
 * whenever there are matches, and the union over every page is the whole list.
 */
export function pageSlice<T>(rows: T[], page: number, pageSize: number): T[] {
  const size = normalizeSize(pageSize);
  const p = Math.max(1, Math.floor(page) || 1);
  return rows.slice((p - 1) * size, p * size);
}

/**
 * The count line above the grid. Takes the CLAMPED page. Worded in tissues, never
 * cells, so it can't collide with the "300 Cells" chip an e2e test matches exactly.
 */
export function resultSummary(
  matched: number,
  total: number,
  page: number,
  pageSize: number,
): string {
  if (total === 0) return '';
  if (matched === 0) return `0 of ${total} tissues`;

  const size = normalizeSize(pageSize);
  if (pageCount(matched, size) === 1) {
    if (matched < total) return `${matched} of ${total} tissues`;
    return `${total} tissue${total === 1 ? '' : 's'}`;
  }

  const start = (page - 1) * size + 1;
  const end = Math.min(page * size, matched);
  return matched < total
    ? `${start}–${end} of ${matched} matching tissues`
    : `${start}–${end} of ${total} tissues`;
}

export type EmptyStateKind =
  | 'none'
  | 'no-tissues'
  | 'no-filter-match'
  | 'no-query-match'
  | 'no-combined-match';

/**
 * Which "nothing here" message to show. Returns the kind, not the copy, so the
 * wording stays in the component rather than frozen into a coverage-gated test.
 */
export function emptyStateKind(
  total: number,
  matched: number,
  queryOnlyCount: number,
  hasQuery: boolean,
  hasFilters: boolean,
): EmptyStateKind {
  if (matched > 0) return 'none';
  if (total === 0) return 'no-tissues';
  // The term matches nothing anywhere, so the chips are not the problem.
  if (hasQuery && queryOnlyCount === 0) return 'no-query-match';
  // Each constraint has hits; only their intersection is empty.
  if (hasQuery && hasFilters) return 'no-combined-match';
  return 'no-filter-match';
}

/**
 * Cards per page, from ?tissuePageSize= on the initial navigation. Same shape as
 * resolveShareBase: read a param, validate, fall back. Takes the search string
 * rather than a Location so node tests never touch window.
 */
export function resolveTissuePageSize(search: string = window.location.search): number {
  const raw = new URLSearchParams(search).get(TISSUE_PAGE_SIZE_PARAM);
  if (raw === null) return DEFAULT_TISSUE_PAGE_SIZE;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return DEFAULT_TISSUE_PAGE_SIZE;
  return Math.min(n, MAX_TISSUE_PAGE_SIZE);
}
