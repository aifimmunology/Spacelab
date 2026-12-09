import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  encodeShareState,
  decodeShareState,
  parseImageSlice,
  parseSessionSlice,
  parseUmapSlice,
  parseCellsSlice,
  parseTranscriptsSlice,
  parseLayersSlice,
  addSavedView,
  getSavedViews,
  deleteSavedView,
  deleteSavedViews,
  savedViewUUID,
  MAX_SAVED_VIEWS,
  MAX_STORED_VIEWS,
  SAVED_VIEWS_KEY,
  type SavedView,
  type SharedState,
} from './shareState';

// Raw base64url encoder mirroring the module's internal one, so we can craft
// payloads that decode to arbitrary (possibly malformed) JSON.
function encodeRaw(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

describe('encode/decode round-trip', () => {
  it('round-trips a full shared state (all settings)', () => {
    const state: SharedState = {
      v: 1,
      uuid: 'abc-123',
      slices: {
        image: {
          visibility: { '0': true, '1': false },
          contrast: { '0': [100, 9000] },
          colors: { '0': [255, 0, 0] },
          viewport: { target: [3500, 7600], zoom: -2.5 },
        },
        cells: {
          annotation: 'CellTypist_predicted_labels',
          hidden: ['T cell', 'B cell'],
          opacity: 0.5,
          renderAs: 'outline',
          resolution: 'high',
          colors: { 'T cell': [10, 20, 30] },
        },
        transcripts: {
          genes: ['FOXP3', 'CD3E'],
          viewType: 'paired',
          paired: ['FOXP3', 'CD3E'],
          focused: 'FOXP3',
          pointSize: 2,
          maxPoints: 500000,
          qScore: 20,
          heatmapOpacity: 0.7,
          gridSize: 25,
          blendedUpperBound: 80,
          colors: { FOXP3: [1, 2, 3] },
        },
        layers: { tissue: true, cells: false, transcripts: true },
      },
    };
    expect(decodeShareState(encodeShareState(state))).toEqual(state);
  });

  it('round-trips bytes that map to + and / in standard base64', () => {
    // 0xFB 0xFF 0xBF chunks land on base64 indices 62 (+) and 63 (/); the
    // url-safe alphabet must map them to - and _ and back losslessly.
    const state: SharedState = { v: 1, uuid: 'ûÿ¿ÿï', slices: {} };
    const encoded = encodeShareState(state);
    expect(encoded).not.toMatch(/[+/=]/);
    expect(decodeShareState(encoded)).toEqual(state);
  });

  it('round-trips unicode in names', () => {
    const state: SharedState = {
      v: 1,
      uuid: 'u',
      slices: { cells: { annotation: 'naïve—Tαβ', hidden: ['Zelltyp ②'] } },
    };
    expect(decodeShareState(encodeShareState(state))).toEqual(state);
  });
});

describe('decode envelope validation', () => {
  it('returns null for absent/empty param', () => {
    expect(decodeShareState(null)).toBeNull();
    expect(decodeShareState(undefined)).toBeNull();
    expect(decodeShareState('')).toBeNull();
  });

  it('returns null for non-base64 / garbage', () => {
    expect(decodeShareState('!!!not base64!!!')).toBeNull();
    expect(decodeShareState('@@@@')).toBeNull();
  });

  it('returns null for valid base64 that is not JSON', () => {
    expect(decodeShareState(encodeRaw('this is not json'))).toBeNull();
  });

  it('returns null when v !== 1', () => {
    expect(decodeShareState(encodeRaw(JSON.stringify({ v: 2, uuid: 'x', slices: {} })))).toBeNull();
    expect(decodeShareState(encodeRaw(JSON.stringify({ uuid: 'x', slices: {} })))).toBeNull();
  });

  it('returns null when uuid is missing or empty', () => {
    expect(decodeShareState(encodeRaw(JSON.stringify({ v: 1, uuid: '', slices: {} })))).toBeNull();
    expect(decodeShareState(encodeRaw(JSON.stringify({ v: 1, slices: {} })))).toBeNull();
    expect(decodeShareState(encodeRaw(JSON.stringify({ v: 1, uuid: 5, slices: {} })))).toBeNull();
  });

  it('returns null when slices is missing or not a plain object', () => {
    expect(decodeShareState(encodeRaw(JSON.stringify({ v: 1, uuid: 'x' })))).toBeNull();
    expect(decodeShareState(encodeRaw(JSON.stringify({ v: 1, uuid: 'x', slices: [] })))).toBeNull();
    expect(
      decodeShareState(encodeRaw(JSON.stringify({ v: 1, uuid: 'x', slices: 'no' }))),
    ).toBeNull();
  });

  it('returns null for a top-level JSON array', () => {
    expect(decodeShareState(encodeRaw(JSON.stringify([1, 2, 3])))).toBeNull();
  });

  it('accepts unknown slice keys (forward-compatible)', () => {
    const env = { v: 1, uuid: 'x', slices: { future: { a: 1 } } };
    expect(decodeShareState(encodeRaw(JSON.stringify(env)))).toEqual(env);
  });
});

describe('image slice guard', () => {
  it('accepts a well-formed value with an explicit active list', () => {
    expect(
      parseImageSlice({
        active: [0, 2],
        visibility: { '0': true, '2': true },
        contrast: { '0': [1, 2] },
      }),
    ).toEqual({
      active: [0, 2],
      visibility: { '0': true, '2': true },
      contrast: { '0': [1, 2] },
    });
  });

  it('derives active from visible channels for legacy (pre-active) share links', () => {
    expect(
      parseImageSlice({
        visibility: { '0': true, '1': false, '2': true },
        contrast: { '0': [1, 2] },
      }),
    ).toEqual({
      active: [0, 2],
      visibility: { '0': true, '1': false, '2': true },
      contrast: { '0': [1, 2] },
    });
  });

  it("reads gamma, including from links that wrote it as 'gamma correction'", () => {
    const base = { active: [0], visibility: { '0': true }, contrast: { '0': [1, 2] } };
    expect(parseImageSlice({ ...base, gamma: { '0': 1.5 } })?.gamma).toEqual({ '0': 1.5 });
    expect(parseImageSlice({ ...base, 'gamma correction': { '0': 2 } })?.gamma).toEqual({
      '0': 2,
    });
  });

  it('rejects malformed shapes', () => {
    expect(parseImageSlice('nope')).toBeNull();
    expect(parseImageSlice(null)).toBeNull();
    expect(parseImageSlice({ visibility: {} })).toBeNull(); // missing contrast
    expect(parseImageSlice({ visibility: { '0': 'yes' }, contrast: {} })).toBeNull(); // non-boolean
    expect(parseImageSlice({ visibility: {}, contrast: { '0': 'x' } })).toBeNull(); // non-array contrast
    expect(parseImageSlice({ visibility: {}, contrast: { '0': [1] } })).toBeNull(); // wrong length
    expect(parseImageSlice({ visibility: {}, contrast: { '0': [1, 'x'] } })).toBeNull(); // non-number
  });

  it('accepts color overrides; drops bad entries but keeps the slice', () => {
    expect(parseImageSlice({ visibility: {}, contrast: {}, colors: { '0': [255, 0, 0] } })).toEqual(
      {
        active: [],
        visibility: {},
        contrast: {},
        colors: { '0': [255, 0, 0] },
      },
    );
    // bad individual color entries dropped; valid ones kept
    expect(
      parseImageSlice({
        visibility: { '0': true },
        contrast: {},
        colors: { '0': [1, 2, 3], '1': 'bad', '2': [1, 2] },
      }),
    ).toEqual({
      active: [0],
      visibility: { '0': true },
      contrast: {},
      colors: { '0': [1, 2, 3] },
    });
    // colors not an object → omitted entirely, core slice still valid
    expect(parseImageSlice({ visibility: {}, contrast: {}, colors: 'nope' })).toEqual({
      active: [],
      visibility: {},
      contrast: {},
    });
  });

  it('accepts gamma overrides; drops non-positive / non-numeric entries', () => {
    expect(
      parseImageSlice({ visibility: {}, contrast: {}, gamma: { '0': 2.2, '1': 0.5 } }),
    ).toEqual({
      active: [],
      visibility: {},
      contrast: {},
      gamma: { '0': 2.2, '1': 0.5 },
    });
    // 0, negative, and non-number entries dropped; valid ones kept
    expect(
      parseImageSlice({
        visibility: {},
        contrast: {},
        gamma: { '0': 1.5, '1': 0, '2': -3, '3': 'x' },
      }),
    ).toEqual({
      active: [],
      visibility: {},
      contrast: {},
      gamma: { '0': 1.5 },
    });
    // gamma not an object → omitted entirely, core slice still valid
    expect(parseImageSlice({ visibility: {}, contrast: {}, gamma: 'nope' })).toEqual({
      active: [],
      visibility: {},
      contrast: {},
    });
  });

  it('accepts a viewport (target + zoom); drops malformed ones', () => {
    expect(
      parseImageSlice({
        visibility: {},
        contrast: {},
        viewport: { target: [3500, 7600], zoom: -2.5 },
      }),
    ).toEqual({
      active: [],
      visibility: {},
      contrast: {},
      viewport: { target: [3500, 7600], zoom: -2.5 },
    });
    // partial viewport (zoom only) is fine
    expect(parseImageSlice({ visibility: {}, contrast: {}, viewport: { zoom: 1 } })).toEqual({
      active: [],
      visibility: {},
      contrast: {},
      viewport: { zoom: 1 },
    });
    // bad target (too short / non-numeric) and bad zoom drop those fields; an
    // empty viewport is omitted entirely, core slice still valid
    expect(
      parseImageSlice({ visibility: {}, contrast: {}, viewport: { target: [1], zoom: 'x' } }),
    ).toEqual({
      active: [],
      visibility: {},
      contrast: {},
    });
    expect(parseImageSlice({ visibility: {}, contrast: {}, viewport: 'nope' })).toEqual({
      active: [],
      visibility: {},
      contrast: {},
    });
  });
});

describe('cells slice guard', () => {
  it('accepts well-formed values, including a null annotation', () => {
    expect(parseCellsSlice({ annotation: null, hidden: [] })).toEqual({
      annotation: null,
      hidden: [],
    });
    expect(parseCellsSlice({ annotation: 'a', hidden: ['x', 'y'] })).toEqual({
      annotation: 'a',
      hidden: ['x', 'y'],
    });
  });

  it('rejects malformed shapes', () => {
    expect(parseCellsSlice('nope')).toBeNull();
    expect(parseCellsSlice({ annotation: 3, hidden: [] })).toBeNull();
    expect(parseCellsSlice({ annotation: 'a', hidden: 'x' })).toBeNull();
    expect(parseCellsSlice({ annotation: 'a', hidden: [1, 2] })).toBeNull();
  });

  it('accepts display settings', () => {
    expect(
      parseCellsSlice({
        annotation: 'a',
        hidden: [],
        opacity: 0.3,
        renderAs: 'outline',
        resolution: 'low',
        colors: { x: [1, 2, 3] },
      }),
    ).toEqual({
      annotation: 'a',
      hidden: [],
      opacity: 0.3,
      renderAs: 'outline',
      resolution: 'low',
      colors: { x: [1, 2, 3] },
    });
  });

  it('accepts points mode with its point size, and drops a non-positive size', () => {
    expect(
      parseCellsSlice({ annotation: 'a', hidden: [], renderAs: 'points', pointSize: 3 }),
    ).toEqual({ annotation: 'a', hidden: [], renderAs: 'points', pointSize: 3 });
    expect(parseCellsSlice({ annotation: 'a', hidden: [], pointSize: 0 })).toEqual({
      annotation: 'a',
      hidden: [],
    });
  });

  it("accepts the zoom-driven 'auto' resolution (the default written by new links)", () => {
    expect(parseCellsSlice({ annotation: null, hidden: [], resolution: 'auto' })).toEqual({
      annotation: null,
      hidden: [],
      resolution: 'auto',
    });
  });

  it('reads custom gene groups leniently, and leaves them out when there are none', () => {
    const base = { genes: ['A'], viewType: 'points' };
    expect(parseTranscriptsSlice(base)).not.toHaveProperty('groups');
    expect(
      parseTranscriptsSlice({ ...base, groups: [['T', ['CD4', 'CD8A']], 'junk', ['E', []]] })
        ?.groups,
    ).toEqual([['T', ['CD4', 'CD8A']]]);
    // A bad groups field never rejects the slice.
    expect(parseTranscriptsSlice({ ...base, groups: 'x' })).toEqual({
      genes: ['A'],
      viewType: 'points',
    });
  });

  it('drops malformed optional settings but keeps the core fields', () => {
    expect(
      parseCellsSlice({
        annotation: 'a',
        hidden: ['x'],
        opacity: 'NaN',
        renderAs: 'bogus',
        resolution: 'ultra',
        colors: 5,
        segmentation: '',
      }),
    ).toEqual({ annotation: 'a', hidden: ['x'] });
  });

  it('keeps the secondary annotation, and drops a malformed one', () => {
    expect(parseCellsSlice({ annotation: 'a', hidden: [], secondary: 'b' })).toEqual({
      annotation: 'a',
      hidden: [],
      secondary: 'b',
    });
    expect(parseCellsSlice({ annotation: 'a', hidden: [], secondary: 7 })).toEqual({
      annotation: 'a',
      hidden: [],
    });
    expect(parseCellsSlice({ annotation: 'a', hidden: [], secondary: '' })).toEqual({
      annotation: 'a',
      hidden: [],
    });
  });

  it('keeps the selected alternative segmentation path', () => {
    expect(
      parseCellsSlice({ annotation: null, hidden: [], segmentation: 'baysor-cell-polygons' }),
    ).toEqual({ annotation: null, hidden: [], segmentation: 'baysor-cell-polygons' });
    expect(parseCellsSlice({ annotation: null, hidden: [], segmentation: 7 })).toEqual({
      annotation: null,
      hidden: [],
    });
  });
});

describe('transcripts slice guard', () => {
  it('accepts points / paired, and opens legacy density links as points', () => {
    expect(parseTranscriptsSlice({ genes: ['A'], viewType: 'points' })).toEqual({
      genes: ['A'],
      viewType: 'points',
    });
    expect(parseTranscriptsSlice({ genes: ['A', 'B'], viewType: 'heatmap', focused: 'B' })).toEqual(
      {
        genes: ['A', 'B'],
        viewType: 'points',
        focused: 'B',
        isolated: 'B',
      },
    );
    expect(
      parseTranscriptsSlice({ genes: ['A', 'B'], viewType: 'paired', paired: ['A', 'B'] }),
    ).toEqual({
      genes: ['A', 'B'],
      viewType: 'paired',
      paired: ['A', 'B'],
    });
  });

  it('rejects malformed shapes', () => {
    expect(parseTranscriptsSlice('nope')).toBeNull();
    expect(parseTranscriptsSlice({ genes: 'FOXP3', viewType: 'points' })).toBeNull(); // string, not array
    expect(parseTranscriptsSlice({ genes: ['A'], viewType: 'bogus' })).toBeNull();
    expect(parseTranscriptsSlice({ genes: ['A'], viewType: 'paired' })).toBeNull(); // paired missing
    expect(parseTranscriptsSlice({ genes: ['A'], viewType: 'paired', paired: ['A'] })).toBeNull(); // not a 2-tuple
    expect(parseTranscriptsSlice({ genes: [1], viewType: 'points' })).toBeNull(); // non-string gene
  });

  it('accepts focused gene + display settings', () => {
    expect(
      parseTranscriptsSlice({
        genes: ['A', 'B'],
        viewType: 'counts',
        focused: 'B',
        isolated: 'A',
        pointSize: 2,
        maxPoints: 1000,
        qScore: 15,
        heatmapOpacity: 0.5,
        gridSize: 40,
        blendedUpperBound: 50,
        colors: { A: [1, 2, 3] },
      }),
    ).toEqual({
      genes: ['A', 'B'],
      viewType: 'counts',
      focused: 'B',
      isolated: 'A',
      pointSize: 2,
      maxPoints: 1000,
      qScore: 15,
      heatmapOpacity: 0.5,
      gridSize: 40,
      blendedUpperBound: 50,
      colors: { A: [1, 2, 3] },
    });
  });

  it('keeps proportional density only when it is a boolean', () => {
    const base = { genes: ['A'], viewType: 'points' };
    expect(parseTranscriptsSlice({ ...base, proportional: true })?.proportional).toBe(true);
    expect(parseTranscriptsSlice({ ...base, proportional: false })?.proportional).toBe(false);
    expect(parseTranscriptsSlice({ ...base, proportional: 'yes' })).not.toHaveProperty(
      'proportional',
    );
  });

  it('drops malformed optional settings but keeps the core fields', () => {
    expect(
      parseTranscriptsSlice({
        genes: ['A'],
        viewType: 'points',
        pointSize: 'big',
        focused: 9,
        colors: { A: 'x' },
      }),
    ).toEqual({ genes: ['A'], viewType: 'points' });
  });
});

describe('layers slice guard', () => {
  it('keeps only boolean visibility fields', () => {
    expect(parseLayersSlice({ tissue: false, cells: true, transcripts: false })).toEqual({
      tissue: false,
      cells: true,
      transcripts: false,
    });
    // missing / non-boolean fields are dropped (default to visible on restore)
    expect(parseLayersSlice({ tissue: false, cells: 'nope' })).toEqual({ tissue: false });
    expect(parseLayersSlice({})).toEqual({});
  });

  it('rejects non-objects', () => {
    expect(parseLayersSlice('nope')).toBeNull();
    expect(parseLayersSlice(null)).toBeNull();
  });
});

// ---- saved views: tissue-set scoping ----
// The store is one per-browser localStorage key shared by every deployment on the
// origin, but each deployment only serves the tissues in its own tissue-set
// manifest. The invariant under test: nothing done in one deployment may delete a
// view belonging to a tissue set it doesn't serve — not the cap's eviction, not
// "Clear all", not a plain read-then-write.
describe('saved views are scoped to the tissue set', () => {
  // Minimal localStorage stand-in (the test env is node, so there isn't one).
  // Torn down again so it can't leak into other files sharing this worker.
  beforeEach(() => {
    let store: Record<string, string> = {};
    (globalThis as any).localStorage = {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => {
        store[k] = String(v);
      },
      removeItem: (k: string) => {
        delete store[k];
      },
      clear: () => {
        store = {};
      },
    };
  });

  afterEach(() => {
    delete (globalThis as any).localStorage;
  });

  const blobFor = (uuid: string) => encodeShareState({ v: 1, uuid, slices: {} });
  const uuidsOf = (views: SavedView[]) => views.map((v) => savedViewUUID(v));

  it('evicts only within the saving scope once the cap is full', () => {
    // A view from another deployment's tissue set, saved first (so it is oldest).
    addSavedView(blobFor('other-tissue'), '', 'foreign', ['other-tissue']);
    // Fill this deployment's scope past the cap.
    for (let i = 0; i < MAX_SAVED_VIEWS + 3; i++) {
      addSavedView(blobFor('mine'), '', `mine-${i}`, ['mine']);
    }
    const views = getSavedViews();
    // The foreign view survives even though it is the oldest entry in the store.
    expect(uuidsOf(views).filter((u) => u === 'other-tissue')).toHaveLength(1);
    // This scope is held at the cap, so the total legitimately exceeds it.
    expect(uuidsOf(views).filter((u) => u === 'mine')).toHaveLength(MAX_SAVED_VIEWS);
    expect(views).toHaveLength(MAX_SAVED_VIEWS + 1);
  });

  it('counts every uuid in the scope against one shared cap', () => {
    const scope = ['a', 'b'];
    for (let i = 0; i < MAX_SAVED_VIEWS; i++) addSavedView(blobFor('a'), '', `a-${i}`, scope);
    addSavedView(blobFor('b'), '', 'b-0', scope);
    const views = getSavedViews();
    expect(views).toHaveLength(MAX_SAVED_VIEWS);
    // The newest 'b' is kept and the oldest 'a' was the one evicted.
    expect(uuidsOf(views)[0]).toBe('b');
    expect(views.map((v) => v.name)).not.toContain('a-0');
  });

  // The new entry is always inside its own scope. Otherwise a uuid absent from the
  // manifest — reachable, since selectedDatasetUUID comes from an unvalidated ?share
  // blob — would be exempt from the cap and accumulate without bound, invisible in
  // every deployment.
  it('still caps saves for a tissue absent from the manifest scope', () => {
    for (let i = 0; i < MAX_SAVED_VIEWS + 3; i++)
      addSavedView(blobFor('ghost'), '', `g-${i}`, ['a', 'b']);
    expect(getSavedViews()).toHaveLength(MAX_SAVED_VIEWS);
  });

  // The saving scope is the manifest PLUS the new view's own uuid, so an off-manifest
  // uuid shares this deployment's one cap (it can only evict views this deployment
  // serves, which is allowed). A third tissue set's views are still out of scope.
  it('caps an off-manifest tissue without touching another tissue set', () => {
    addSavedView(blobFor('other-tissue'), '', 'foreign', ['other-tissue']);
    for (let i = 0; i < MAX_SAVED_VIEWS + 2; i++)
      addSavedView(blobFor('ghost'), '', `g-${i}`, ['a']);
    const views = getSavedViews();
    expect(uuidsOf(views).filter((u) => u === 'ghost')).toHaveLength(MAX_SAVED_VIEWS);
    expect(uuidsOf(views).filter((u) => u === 'other-tissue')).toHaveLength(1);
  });

  it("narrows to the new view's own tissue when the manifest is unknown", () => {
    addSavedView(blobFor('other-tissue'), '', 'foreign', ['other-tissue']);
    for (let i = 0; i < MAX_SAVED_VIEWS + 2; i++)
      addSavedView(blobFor('mine'), '', `mine-${i}`, null);
    const views = getSavedViews();
    expect(uuidsOf(views).filter((u) => u === 'other-tissue')).toHaveLength(1);
    expect(uuidsOf(views).filter((u) => u === 'mine')).toHaveLength(MAX_SAVED_VIEWS);
  });

  it('deletes only the ids handed to it ("Clear all" is scoped by its caller)', () => {
    addSavedView(blobFor('other-tissue'), '', 'foreign', ['other-tissue']);
    addSavedView(blobFor('mine'), '', 'a', ['mine']);
    addSavedView(blobFor('mine'), '', 'b', ['mine']);
    const inScope = getSavedViews().filter((v) => savedViewUUID(v) === 'mine');
    const left = deleteSavedViews(inScope.map((v) => v.id));
    expect(left.map((v) => v.name)).toEqual(['foreign']);
    expect(getSavedViews().map((v) => v.name)).toEqual(['foreign']);
  });

  // Entries that no longer decode belong to no tissue set, so no deployment can list
  // or clear them. They are the one thing the total backstop is allowed to reclaim.
  it('reclaims undecodable orphans, but never readable foreign views', () => {
    const orphans = Array.from({ length: MAX_STORED_VIEWS + 5 }, (_, i) => ({
      id: `orphan-${i}`,
      blob: 'not-a-valid-blob',
      thumbnail: '',
      savedAt: i,
    }));
    const foreign = { id: 'foreign', blob: blobFor('other-tissue'), thumbnail: '', savedAt: 0 };
    localStorage.setItem(SAVED_VIEWS_KEY, JSON.stringify([...orphans, foreign]));

    addSavedView(blobFor('mine'), '', 'new', ['mine']);
    const views = getSavedViews();
    expect(views.length).toBeLessThanOrEqual(MAX_STORED_VIEWS);
    // The readable foreign view and the new one both survive the reclaim.
    expect(views.some((v) => v.id === 'foreign')).toBe(true);
    expect(views.some((v) => v.name === 'new')).toBe(true);
    // Reclaimed oldest-first: the list is newest-first, so the tail goes.
    expect(views.some((v) => v.id === `orphan-${MAX_STORED_VIEWS + 4}`)).toBe(false);
    expect(views.some((v) => v.id === 'orphan-0')).toBe(true);
  });

  it('reports a failed write instead of claiming the view was saved', () => {
    (globalThis as any).localStorage.setItem = () => {
      throw new Error('QuotaExceededError');
    };
    const { views, persisted } = addSavedView(blobFor('mine'), '', 'nope', ['mine']);
    expect(persisted).toBe(false);
    // The returned list is the store as it actually is — no phantom entry.
    expect(views.some((v) => v.name === 'nope')).toBe(false);
  });

  it('does not truncate on read, so a later write cannot drop the overflow', () => {
    const many = Array.from({ length: MAX_SAVED_VIEWS + 5 }, (_, i) => ({
      id: `id-${i}`,
      blob: blobFor(`t-${i}`),
      thumbnail: '',
      savedAt: i,
    }));
    localStorage.setItem(SAVED_VIEWS_KEY, JSON.stringify(many));
    expect(getSavedViews()).toHaveLength(MAX_SAVED_VIEWS + 5);
    // A delete in one scope rewrites the list; the rest must still be there.
    expect(deleteSavedView('id-0')).toHaveLength(MAX_SAVED_VIEWS + 4);
    expect(getSavedViews()).toHaveLength(MAX_SAVED_VIEWS + 4);
  });
});

describe('umap slice guard', () => {
  it('reads the pane and its settings, dropping malformed settings', () => {
    expect(parseUmapSlice({ side: 'right', pointSize: 2, gene: 'CD4' })).toEqual({
      side: 'right',
      pointSize: 2,
      gene: 'CD4',
    });
    expect(parseUmapSlice({ side: null, pointSize: -1, gene: '' })).toEqual({ side: null });
    expect(parseUmapSlice({ side: 'top' })).toBeNull();
    expect(parseUmapSlice('left')).toBeNull();
  });
});

describe('session slice guard', () => {
  it('keeps a well-formed lasso ring and drops a bad one', () => {
    expect(
      parseSessionSlice({ section: 'lasso', lasso: { ring: [0, 0, 1, 0, 1, 1], tab: 'cells' } }),
    ).toEqual({
      section: 'lasso',
      lasso: { ring: [0, 0, 1, 0, 1, 1], tab: 'cells' },
    });
    expect(parseSessionSlice({ lasso: { ring: [0, 0, 1] } })).toEqual({});
    expect(parseSessionSlice(null)).toBeNull();
  });
});
