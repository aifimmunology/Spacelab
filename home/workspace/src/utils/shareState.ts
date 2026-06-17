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

export const SHARE_PARAM = 'share';

export interface SharedState {
  v: 1;
  uuid: string;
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
  return { v: 1, uuid: parsed.uuid, slices: parsed.slices };
}

// Reads ?share from the current URL once and decodes it (null if absent/invalid).
export function getSharedStateFromUrl(): SharedState | null {
  const raw = new URLSearchParams(window.location.search).get(SHARE_PARAM);
  return decodeShareState(raw);
}

// ---- per-slice shape guards (pure) ----
// Each returns a typed value or null. A null result means "skip restore for this
// slice" — the malformed value never reaches a React setter.

export interface ImageShareValue {
  visibility: Record<string, boolean>; // by channel_number (JSON object keys are strings)
  contrast: Record<string, [number, number]>;
}

export function parseImageSlice(value: unknown): ImageShareValue | null {
  if (!isPlainObject(value)) return null;
  const { visibility, contrast } = value;
  if (!isPlainObject(visibility) || !isPlainObject(contrast)) return null;
  for (const k of Object.keys(visibility)) {
    if (typeof visibility[k] !== 'boolean') return null;
  }
  for (const k of Object.keys(contrast)) {
    const c = contrast[k];
    if (!Array.isArray(c) || c.length !== 2 || typeof c[0] !== 'number' || typeof c[1] !== 'number') {
      return null;
    }
  }
  return {
    visibility: visibility as Record<string, boolean>,
    contrast: contrast as Record<string, [number, number]>,
  };
}

export interface CellsShareValue {
  annotation: string | null; // the cell-annotation dropdown value
  hidden: string[]; // category NAMES whose layer is toggled off
}

export function parseCellsSlice(value: unknown): CellsShareValue | null {
  if (!isPlainObject(value)) return null;
  const { annotation, hidden } = value;
  if (annotation !== null && typeof annotation !== 'string') return null;
  if (!Array.isArray(hidden) || !hidden.every((h) => typeof h === 'string')) return null;
  return { annotation: (annotation ?? null) as string | null, hidden: hidden as string[] };
}

export type TranscriptsViewType = 'points' | 'heatmap' | 'paired';

export interface TranscriptsShareValue {
  genes: string[];
  viewType: TranscriptsViewType;
  paired?: [string, string]; // only when viewType === 'paired'
}

export function parseTranscriptsSlice(value: unknown): TranscriptsShareValue | null {
  if (!isPlainObject(value)) return null;
  const { genes, viewType, paired } = value;
  if (!Array.isArray(genes) || !genes.every((g) => typeof g === 'string')) return null;
  if (viewType !== 'points' && viewType !== 'heatmap' && viewType !== 'paired') return null;
  if (viewType === 'paired') {
    if (!Array.isArray(paired) || paired.length !== 2 || !paired.every((p) => typeof p === 'string')) {
      return null;
    }
    return { genes: genes as string[], viewType, paired: [paired[0] as string, paired[1] as string] };
  }
  return { genes: genes as string[], viewType };
}
