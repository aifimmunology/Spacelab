// Shareable app state — encode the current per-dataset view into a URL query
// param (?share=<base64url>) and reconstruct it when the link is opened.
//
// CONTRACT (read before refactoring any restore site):
//  - The top-level envelope here is GENERIC: `slices` is keyed by slice key and
//    each layer owns its own typed sub-shape + restore logic, co-located with
//    that layer (see useImageLayer / useCellsLayer / useTranscriptsLayer). Adding
//    a new shareable slice needs NO change to the envelope encode/decode below —
//    only a new per-slice parse guard here (kept here, not in the layer, so the
//    codec test can exercise shape validation without importing React modules) +
//    a serialize/restore pair next to the feature, plus one entry in App's
//    `shareSlices` array.
//  - A malformed or stale blob MUST degrade (skip restore), never crash. The
//    envelope is validated in `decodeShareState`; each slice's shape is validated
//    by its `parse*` guard before any value reaches a React setter.
//  - Bump `v` only for a BREAKING change to an existing slice's shape (decode then
//    rejects old/new mismatches → landing). Additive slices need no bump: old
//    links omit the key (restore no-ops to defaults); newer links carry unknown
//    keys that an older build simply ignores.

import { parseSharedGroups, type SharedGroups } from './geneGroups';

export const SHARE_PARAM = 'share';

export interface SharedState {
  v: 1;
  uuid: string;
  // The rootUrl the view's data was loaded from, when it ISN'T this deployment's
  // own default origin (i.e. a connected bucket). Without this, a shared/saved
  // link for a bucket-connected view carries only the uuid + camera/layer
  // state — enough to LOOK like it resolves, but with nowhere to fetch the
  // actual tissue data from once opened on a fresh session (new browser, or
  // this same one after sessionStorage's bucket connection is gone). Omitted
  // for the common case (this deployment's own data) so old links, and links
  // shared between two sessions of the same non-bucket deployment, are
  // unaffected.
  rootUrl?: string;
  slices: Record<string, unknown>;
}

export interface ShareSlice {
  key: string;
  // The slice's current serialized value, captured at call time (i.e. when the
  // user clicks share). Returning undefined omits the slice from the URL.
  serialize: () => unknown;
  // Names present in a restored blob that no longer exist in this dataset
  // (e.g. a deleted gene / annotation category). Surfaced as a soft warning.
  dropped: string[];
}

// ---- base64url (UTF-8 safe) ----

function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  // btoa -> base64; map to the URL-safe alphabet and drop padding.
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(input: string): string {
  const b64 = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64.length % 4 === 0 ? b64 : b64 + '='.repeat(4 - (b64.length % 4));
  const binary = atob(padded); // throws on characters outside the base64 alphabet
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

// ---- envelope ----

export function encodeShareState(state: SharedState): string {
  return toBase64Url(JSON.stringify(state));
}

function isPlainObject(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

// Validates only the envelope. Per-slice shapes are validated lazily by each
// slice's parse guard at restore time, so an unrecognized/garbage slice value
// can't take down the whole restore.
export function decodeShareState(raw: string | null | undefined): SharedState | null {
  if (!raw) return null;
  let json: string;
  try {
    json = fromBase64Url(raw);
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  if (parsed.v !== 1) return null;
  if (typeof parsed.uuid !== 'string' || parsed.uuid.length === 0) return null;
  if (!isPlainObject(parsed.slices)) return null;
  const rootUrl =
    typeof parsed.rootUrl === 'string' && parsed.rootUrl.length > 0 ? parsed.rootUrl : undefined;
  return { v: 1, uuid: parsed.uuid, slices: parsed.slices, ...(rootUrl ? { rootUrl } : {}) };
}

// True if the current URL carries a ?share param at all (regardless of whether
// its value is valid). Lets the caller distinguish "no share link" (stay silent)
// from "share link present but unparseable" (warn + fall back to base URL).
// Defensive: never throws.
export function hasShareParam(): boolean {
  try {
    return new URLSearchParams(window.location.search).has(SHARE_PARAM);
  } catch {
    return false;
  }
}

// Reads ?share from the current URL once and decodes it (null if absent/invalid).
// Fully defensive: any failure reading the URL or decoding the value yields null,
// so a malformed link can never crash app startup — the caller falls back to the
// base view.
export function getSharedStateFromUrl(): SharedState | null {
  try {
    const raw = new URLSearchParams(window.location.search).get(SHARE_PARAM);
    return decodeShareState(raw);
  } catch {
    return null;
  }
}

// ---- saved views (localStorage) ----
// A "Save view" button persists the current share blob + a thumbnail so the user
// can resume it on a later visit (from the landing page's "Saved views" column).
// Each entry stores the SAME base64url payload as a ?share link, so loading one
// just reloads with ?share=<blob> and reuses the whole restore path.
//
// SCOPING (the reason the cap is not a simple global cap): this key is per-browser
// and shared by every deployment on the origin, but a deployment only serves the
// tissues in ITS tissue-set-manifest. A view saved against another deployment's
// tissue set is invisible here and MUST survive everything done here — no code
// path may delete a view outside the caller's scope. So MAX_SAVED_VIEWS is a
// PER-SCOPE cap: eviction only ever drops the oldest view within the same scope,
// and the stored total across all tissue sets can legitimately exceed it.

// Exported for tests, so renaming the key can't leave a silently-passing test.
export const SAVED_VIEWS_KEY = 'spatial-data-explorer:saved-views';
export const MAX_SAVED_VIEWS = 10;

// Hard ceiling on the whole store across every tissue set. Only entries that no
// longer DECODE are reclaimed to get back under it (see addSavedView): those
// belong to no tissue set, so no deployment can ever show or delete them, and
// they would otherwise leak until the origin's storage quota throws. A readable
// view from another tissue set is never dropped, however full the store is.
export const MAX_STORED_VIEWS = 60;

export interface SavedView {
  id: string; // stable id for load/delete
  blob: string; // the base64url payload, identical to a ?share value
  thumbnail: string; // small JPEG data URL of the view (may be '' if capture failed)
  savedAt: number; // epoch ms
  name?: string; // optional user-supplied name/description shown on the card
}

// All localStorage access is wrapped: in private/locked-down contexts it can throw,
// and a malformed entry should degrade to "no saved views" rather than crash.
export function getSavedViews(): SavedView[] {
  try {
    const raw = localStorage.getItem(SAVED_VIEWS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // NOT truncated to MAX_SAVED_VIEWS here: the cap is per-scope, so the stored
    // total is legitimately larger. Truncating on read would let the next write
    // (any save or delete) silently persist the truncated list and drop another
    // tissue set's views.
    return parsed
      .filter(
        (v) =>
          v &&
          typeof v.id === 'string' &&
          typeof v.blob === 'string' &&
          typeof v.thumbnail === 'string',
      )
      .map((v) => ({
        id: v.id,
        blob: v.blob,
        thumbnail: v.thumbnail,
        savedAt: Number(v.savedAt) || 0,
        ...(typeof v.name === 'string' && v.name ? { name: v.name } : {}),
      }));
  } catch {
    return [];
  }
}

// Reports whether the write landed: a full quota throws here, and a caller that
// showed "saved!" anyway would leave the user with a view that vanishes on reload.
function persistSavedViews(views: SavedView[]): { views: SavedView[]; persisted: boolean } {
  try {
    localStorage.setItem(SAVED_VIEWS_KEY, JSON.stringify(views));
    return { views, persisted: true };
  } catch (err) {
    console.warn('Failed to persist saved views to localStorage', err);
    return { views, persisted: false };
  }
}

// The dataset UUID a saved view belongs to, or null if its blob no longer decodes.
export function savedViewUUID(view: SavedView): string | null {
  return decodeShareState(view.blob)?.uuid ?? null;
}

// Prepend a new saved view. Returns the resulting list plus whether it actually
// reached localStorage, so the caller can report a failed save instead of claiming
// success (`views` is the unchanged stored list when the write failed).
//
// `scopeUUIDs` is the set of dataset UUIDs in the CURRENT tissue-set manifest: the
// MAX_SAVED_VIEWS cap counts only views in that scope, and only such views are ever
// evicted. Scope: see the SCOPING note above.
export function addSavedView(
  blob: string,
  thumbnail: string,
  name?: string,
  scopeUUIDs?: string[] | null,
): { views: SavedView[]; persisted: boolean } {
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const trimmed = name?.trim();
  const entry: SavedView = {
    id,
    blob,
    thumbnail,
    savedAt: Date.now(),
    ...(trimmed ? { name: trimmed } : {}),
  };

  // The new entry is ALWAYS inside its own scope, even when its UUID is absent from
  // the manifest (it can be: `selectedDatasetUUID` comes from an unvalidated ?share
  // blob, which may name another deployment's tissue). Leaving it out of scope would
  // exempt that UUID from the cap entirely and let it accumulate without bound.
  const ownUUID = decodeShareState(blob)?.uuid;
  const scope = new Set(scopeUUIDs ?? []);
  if (ownUUID) scope.add(ownUUID);

  // Walk newest-first and keep every out-of-scope view unconditionally, counting
  // only in-scope views against the cap. The new entry is first, so what gets
  // dropped is the oldest in-scope view — never another tissue set's.
  let kept = 0;
  let next = [entry, ...getSavedViews()].filter((view) => {
    const uuid = savedViewUUID(view);
    if (uuid == null || !scope.has(uuid)) return true;
    kept += 1;
    return kept <= MAX_SAVED_VIEWS;
  });

  // Backstop for undecodable orphans (see MAX_STORED_VIEWS). Oldest first, and
  // never the entry we just added.
  if (next.length > MAX_STORED_VIEWS) {
    const doomed = new Set<string>();
    for (let i = next.length - 1; i >= 0 && next.length - doomed.size > MAX_STORED_VIEWS; i--) {
      if (next[i].id !== entry.id && savedViewUUID(next[i]) == null) doomed.add(next[i].id);
    }
    if (doomed.size > 0) next = next.filter((v) => !doomed.has(v.id));
  }

  const { persisted } = persistSavedViews(next);
  // On failure re-read the store, so the UI never shows a view that isn't there.
  return { views: persisted ? next : getSavedViews(), persisted };
}

// Remove a saved view by id; returns the updated list.
export function deleteSavedView(id: string): SavedView[] {
  return deleteSavedViews([id]);
}

// Remove the given saved views by id; returns the updated list. This is what
// "Clear all" uses: it takes explicit ids rather than wiping the key, so the caller
// decides the scope. Deliberately NOT a blanket wipe — no caller can know what else
// is in there. Scope: see the SCOPING note above.
export function deleteSavedViews(ids: string[]): SavedView[] {
  const doomed = new Set(ids);
  return persistSavedViews(getSavedViews().filter((v) => !doomed.has(v.id))).views;
}

// ---- per-slice shape guards (pure) ----
// Each returns a typed value or null. A null result means "skip restore for this
// slice" — the malformed value never reaches a React setter.
//
// Identity fields ("what am I looking at": channels, gene selection, view type,
// annotation) are validated STRICTLY — a bad one rejects the whole slice. The
// optional SETTINGS fields (colors, opacities, sizes, thresholds, …) are validated
// LENIENTLY — a malformed one is dropped individually so it can't take down the
// rest of the restore, and a missing one falls back to the app default. This is
// also what keeps old/new links cross-compatible: unknown keys are ignored,
// absent keys no-op.

function asFiniteNumber(x: unknown): number | undefined {
  return typeof x === 'number' && Number.isFinite(x) ? x : undefined;
}

function asRgb(x: unknown): [number, number, number] | undefined {
  return Array.isArray(x) &&
    x.length === 3 &&
    x.every((n) => typeof n === 'number' && Number.isFinite(n))
    ? [x[0] as number, x[1] as number, x[2] as number]
    : undefined;
}

// Color override map keyed by channel number / celltype / gene name. Drops
// malformed individual entries; returns undefined when absent or fully empty.
function asColorMap(x: unknown): Record<string, [number, number, number]> | undefined {
  if (!isPlainObject(x)) return undefined;
  const out: Record<string, [number, number, number]> = {};
  for (const k of Object.keys(x)) {
    const rgb = asRgb(x[k]);
    if (rgb) out[k] = rgb;
  }
  return Object.keys(out).length ? out : undefined;
}

function asNumberArray(x: unknown): number[] | undefined {
  return Array.isArray(x) &&
    x.length > 0 &&
    x.every((n) => typeof n === 'number' && Number.isFinite(n))
    ? (x as number[])
    : undefined;
}

// Orthographic camera: `target` is the [x, y(, z)] center, `zoom` a scalar (or
// per-axis array). Each field is validated independently; returns undefined if
// neither survives.
export interface ViewportShareValue {
  target?: number[];
  zoom?: number | number[];
}

function asViewport(x: unknown): ViewportShareValue | undefined {
  if (!isPlainObject(x)) return undefined;
  const out: ViewportShareValue = {};
  const target = asNumberArray(x.target);
  if (target && target.length >= 2) out.target = target;
  const zoomNum = asFiniteNumber(x.zoom);
  if (zoomNum !== undefined) out.zoom = zoomNum;
  else {
    const zoomArr = asNumberArray(x.zoom);
    if (zoomArr) out.zoom = zoomArr;
  }
  return out.target !== undefined || out.zoom !== undefined ? out : undefined;
}

export interface ImageShareValue {
  active: number[]; // ordered channel_numbers of the displayed marker channels
  visibility: Record<string, boolean>; // eye toggle per active channel (by channel_number)
  contrast: Record<string, [number, number]>;
  colors?: Record<string, [number, number, number]>; // per-channel color overrides
  gamma?: Record<string, number>; // per-channel gamma correction (by channel_number)
  viewport?: ViewportShareValue; // detail-view camera (pan + zoom) over the whole scene
}

function asGammaMap(x: unknown): Record<string, number> | undefined {
  if (!isPlainObject(x)) return undefined;
  const out: Record<string, number> = {};
  for (const k of Object.keys(x)) {
    const g = x[k];
    if (typeof g === 'number' && Number.isFinite(g) && g > 0) out[k] = g;
  }
  return Object.keys(out).length ? out : undefined;
}

export function parseImageSlice(value: unknown): ImageShareValue | null {
  if (!isPlainObject(value)) return null;
  const { visibility, contrast, active } = value;
  if (!isPlainObject(visibility) || !isPlainObject(contrast)) return null;
  for (const k of Object.keys(visibility)) {
    if (typeof visibility[k] !== 'boolean') return null;
  }
  for (const k of Object.keys(contrast)) {
    const c = contrast[k];
    if (
      !Array.isArray(c) ||
      c.length !== 2 ||
      typeof c[0] !== 'number' ||
      typeof c[1] !== 'number'
    ) {
      return null;
    }
  }
  // `active` is the current shape. Older share links predate it — derive the
  // active set from the channels whose visibility was toggled on.
  let activeList: number[];
  if (Array.isArray(active) && active.every((n) => typeof n === 'number')) {
    activeList = active as number[];
  } else {
    activeList = Object.keys(visibility)
      .filter((k) => visibility[k])
      .map(Number);
  }
  const out: ImageShareValue = {
    active: activeList,
    visibility: visibility as Record<string, boolean>,
    contrast: contrast as Record<string, [number, number]>,
  };
  const colors = asColorMap(value.colors);
  if (colors) out.colors = colors;
  // Links made before the key was fixed wrote it as 'gamma correction'.
  const gamma = asGammaMap(value.gamma ?? value['gamma correction']);
  if (gamma) out.gamma = gamma;
  const viewport = asViewport(value.viewport);
  if (viewport) out.viewport = viewport;
  return out;
}

export type CellsRenderAs = 'solid' | 'outline' | 'points';
// 'auto' derives the level from the zoom; the pinned levels predate it and still
// restore as pinned so older links keep looking the way they were shared.
export type PolygonResolution = 'auto' | 'low' | 'medium' | 'high';

export interface CellsShareValue {
  annotation: string | null; // the cell-annotation dropdown value
  secondary?: string; // the secondary-annotation column; absent = none selected
  hidden: string[]; // category NAMES whose layer is toggled off
  opacity?: number; // polygon opacity slider
  renderAs?: CellsRenderAs; // "view cells as": solid fill, outline or center points
  resolution?: PolygonResolution; // polygon resolution level
  lineWidth?: number; // outline line width (pixels), used in outline mode
  pointSize?: number; // point radius (pixels), used in points mode
  colors?: Record<string, [number, number, number]>; // per-celltype color overrides (by name)
  segmentation?: string; // manifest "segmentations" path; absent = the default outlines
}

export function parseCellsSlice(value: unknown): CellsShareValue | null {
  if (!isPlainObject(value)) return null;
  const { annotation, hidden, renderAs, resolution } = value;
  if (annotation !== null && typeof annotation !== 'string') return null;
  if (!Array.isArray(hidden) || !hidden.every((h) => typeof h === 'string')) return null;
  const out: CellsShareValue = {
    annotation: (annotation ?? null) as string | null,
    hidden: hidden as string[],
  };
  const opacity = asFiniteNumber(value.opacity);
  if (opacity !== undefined) out.opacity = opacity;
  if (renderAs === 'solid' || renderAs === 'outline' || renderAs === 'points')
    out.renderAs = renderAs;
  if (
    resolution === 'auto' ||
    resolution === 'low' ||
    resolution === 'medium' ||
    resolution === 'high'
  )
    out.resolution = resolution;
  const lineWidth = asFiniteNumber(value.lineWidth);
  if (lineWidth !== undefined) out.lineWidth = lineWidth;
  const pointSize = asFiniteNumber(value.pointSize);
  if (pointSize !== undefined && pointSize > 0) out.pointSize = pointSize;
  const colors = asColorMap(value.colors);
  if (colors) out.colors = colors;
  if (typeof value.secondary === 'string' && value.secondary.length > 0)
    out.secondary = value.secondary;
  if (typeof value.segmentation === 'string' && value.segmentation.length > 0)
    out.segmentation = value.segmentation;
  return out;
}

export type TranscriptsViewType = 'points' | 'paired' | 'counts' | 'scores';

export interface TranscriptsShareValue {
  genes: string[];
  viewType: TranscriptsViewType;
  paired?: [string, string]; // only when viewType === 'paired'
  focused?: string; // gene the Counts view colors the cells by
  isolated?: string; // gene shown alone in the Points view
  pointSize?: number;
  pointOpacity?: number;
  maxPoints?: number;
  qScore?: number; // transcript quality-score threshold
  heatmapOpacity?: number;
  gridSize?: number; // paired bin size
  blendedUpperBound?: number; // paired blend upper bound
  colors?: Record<string, [number, number, number]>; // per-gene color overrides (by name)
  weights?: Record<string, number>; // per-gene score weights (only when viewType === 'scores')
  zScore?: boolean; // standardize genes before averaging (only when viewType === 'scores')
  proportional?: boolean; // streamed points share the budget by abundance, not evenly
  groups?: SharedGroups; // the user's own gene groups, by gene name
}

export function parseTranscriptsSlice(value: unknown): TranscriptsShareValue | null {
  if (!isPlainObject(value)) return null;
  const { genes, viewType, paired, focused } = value;
  if (!Array.isArray(genes) || !genes.every((g) => typeof g === 'string')) return null;
  // Links from before the single-gene density view was removed open as Points with
  // that gene shown alone.
  const legacyDensity = viewType === 'heatmap';
  if (
    viewType !== 'points' &&
    !legacyDensity &&
    viewType !== 'paired' &&
    viewType !== 'counts' &&
    viewType !== 'scores'
  )
    return null;
  const out: TranscriptsShareValue = {
    genes: genes as string[],
    viewType: legacyDensity ? 'points' : (viewType as TranscriptsViewType),
  };
  if (viewType === 'paired') {
    if (
      !Array.isArray(paired) ||
      paired.length !== 2 ||
      !paired.every((p) => typeof p === 'string')
    ) {
      return null;
    }
    out.paired = [paired[0] as string, paired[1] as string];
  }
  if (typeof focused === 'string') out.focused = focused;
  if (typeof value.isolated === 'string') out.isolated = value.isolated;
  else if (legacyDensity && typeof focused === 'string') out.isolated = focused;
  const pointSize = asFiniteNumber(value.pointSize);
  if (pointSize !== undefined) out.pointSize = pointSize;
  const pointOpacity = asFiniteNumber(value.pointOpacity);
  if (pointOpacity !== undefined) out.pointOpacity = pointOpacity;
  const maxPoints = asFiniteNumber(value.maxPoints);
  if (maxPoints !== undefined) out.maxPoints = maxPoints;
  if (typeof value.proportional === 'boolean') out.proportional = value.proportional;
  const qScore = asFiniteNumber(value.qScore);
  if (qScore !== undefined) out.qScore = qScore;
  const heatmapOpacity = asFiniteNumber(value.heatmapOpacity);
  if (heatmapOpacity !== undefined) out.heatmapOpacity = heatmapOpacity;
  const gridSize = asFiniteNumber(value.gridSize);
  if (gridSize !== undefined) out.gridSize = gridSize;
  const blendedUpperBound = asFiniteNumber(value.blendedUpperBound);
  if (blendedUpperBound !== undefined) out.blendedUpperBound = blendedUpperBound;
  const colors = asColorMap(value.colors);
  if (colors) out.colors = colors;
  if (isPlainObject(value.weights)) {
    const weights: Record<string, number> = {};
    Object.entries(value.weights).forEach(([k, v]) => {
      const n = asFiniteNumber(v);
      if (n !== undefined) weights[k] = n;
    });
    if (Object.keys(weights).length) out.weights = weights;
  }
  if (typeof value.zScore === 'boolean') out.zScore = value.zScore;
  const groups = parseSharedGroups(value.groups);
  if (groups) out.groups = groups;
  return out;
}

export interface LayersShareValue {
  tissue?: boolean;
  cells?: boolean;
  transcripts?: boolean;
}

// Whole-layer visibility — the sidebar eye toggles for the tissue / cells /
// transcripts layers. All fields optional; a missing one falls back to the app
// default (visible) on restore.
export function parseLayersSlice(value: unknown): LayersShareValue | null {
  if (!isPlainObject(value)) return null;
  const out: LayersShareValue = {};
  if (typeof value.tissue === 'boolean') out.tissue = value.tissue;
  if (typeof value.cells === 'boolean') out.cells = value.cells;
  if (typeof value.transcripts === 'boolean') out.transcripts = value.transcripts;
  return out;
}

export type UmapSide = 'left' | 'right';

export interface UmapShareValue {
  side: UmapSide | null; // where the UMAP pane is open; null = closed
  pointSize?: number; // only when moved off the size-by-point-count default
  gene?: string; // colored by this gene's expression; absent = by the cell annotation
}

// The UMAP pane. A bad side rejects the slice; the optional settings are each
// dropped on their own when malformed.
export function parseUmapSlice(value: unknown): UmapShareValue | null {
  if (!isPlainObject(value)) return null;
  const { side } = value;
  if (side !== null && side !== 'left' && side !== 'right') return null;
  const out: UmapShareValue = { side };
  const pointSize = asFiniteNumber(value.pointSize);
  if (pointSize !== undefined && pointSize > 0) out.pointSize = pointSize;
  if (typeof value.gene === 'string' && value.gene.length > 0) out.gene = value.gene;
  return out;
}

// What a reload to apply a preset carries over from the session it replaces, so
// applying one doesn't cost the user their place: the open sidebar panel and the
// lasso selection. Never part of a shared link or saved view (a lasso selection is
// not shareable), only of the reload a preset makes.
export interface SessionShareValue {
  section?: string; // the open sidebar panel
  lasso?: { ring: number[]; tab?: string };
}

export function parseSessionSlice(value: unknown): SessionShareValue | null {
  if (!isPlainObject(value)) return null;
  const out: SessionShareValue = {};
  if (typeof value.section === 'string') out.section = value.section;
  const lasso = value.lasso;
  if (isPlainObject(lasso)) {
    const ring = asNumberArray(lasso.ring);
    if (ring && ring.length >= 6 && ring.length % 2 === 0) {
      out.lasso = { ring, ...(typeof lasso.tab === 'string' ? { tab: lasso.tab } : {}) };
    }
  }
  return out;
}
