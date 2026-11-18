// Presets: named sets of display settings saved in this browser and applied to any
// tissue — the chosen markers and their contrast/colors, the cell annotation, the
// genes, and which layers are shown.
//
// A preset is the share-link slices (see shareState.ts) made tissue-independent:
// image channels are keyed by NAME, not channel_number (which differs between
// tissues), and what only makes sense for one tissue (the camera, the segmentation)
// is left out. Applying one turns it back into a share blob for the open tissue and
// reloads with it, so every layer's restore path is reused unchanged.

import {
  type CellsShareValue,
  type ImageShareValue,
  type LayersShareValue,
  type TranscriptsShareValue,
  type UmapShareValue,
  parseCellsSlice,
  parseImageSlice,
  parseLayersSlice,
  parseTranscriptsSlice,
  parseUmapSlice,
} from './shareState';

export const PRESETS_KEY = 'spacelab:presets';
// Each is a few KB at most; this keeps the list browsable, not storage bounded.
export const MAX_PRESETS = 50;
export const MAX_PRESET_NAME = 60;

type Rgb = [number, number, number];

export interface PresetImage {
  active: string[]; // displayed markers, by channel name, in order
  visibility: Record<string, boolean>;
  contrast?: Record<string, [number, number]>; // only when saved with contrast limits
  colors?: Record<string, Rgb>;
  gamma?: Record<string, number>;
}

export interface PresetSettings {
  image?: PresetImage;
  cells?: Omit<CellsShareValue, 'segmentation'>;
  transcripts?: TranscriptsShareValue;
  layers?: LayersShareValue;
  umap?: UmapShareValue;
}

export interface Preset {
  id: string;
  name: string;
  savedAt: number; // epoch ms
  settings: PresetSettings;
}

// The tissue's channels, as the image layer knows them.
export interface ChannelRef {
  channel_number: number;
  channel_name: string;
}

// ---- conversion ----

const byNumber = <T>(
  map: Record<string, T> | undefined,
  nameOf: Map<number, string>,
): Record<string, T> | undefined => {
  if (!map) return undefined;
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(map)) {
    const name = nameOf.get(Number(k));
    if (name !== undefined) out[name] = v;
  }
  return Object.keys(out).length ? out : undefined;
};

const byName = <T>(
  map: Record<string, T> | undefined,
  numberOf: Map<string, number>,
): Record<string, T> | undefined => {
  if (!map) return undefined;
  const out: Record<string, T> = {};
  for (const [name, v] of Object.entries(map)) {
    const n = numberOf.get(name);
    if (n !== undefined) out[String(n)] = v;
  }
  return Object.keys(out).length ? out : undefined;
};

// The open tissue's share slices -> a preset's settings. Slices that fail their
// guard are left out, so the preset simply doesn't touch that layer.
export function presetFromSlices(
  slices: Record<string, unknown>,
  channels: ChannelRef[],
  includeContrast: boolean,
): PresetSettings {
  const settings: PresetSettings = {};
  const image = parseImageSlice(slices.image);
  if (image) {
    const nameOf = new Map(channels.map((c) => [c.channel_number, c.channel_name]));
    settings.image = {
      active: image.active.flatMap((n) => nameOf.get(n) ?? []),
      visibility: byNumber(image.visibility, nameOf) ?? {},
      ...(includeContrast ? { contrast: byNumber(image.contrast, nameOf) } : {}),
      colors: byNumber(image.colors, nameOf),
      gamma: byNumber(image.gamma, nameOf),
    };
  }
  const cells = parseCellsSlice(slices.cells);
  if (cells) {
    const { segmentation: _tissueOnly, ...rest } = cells;
    settings.cells = rest;
  }
  const transcripts = parseTranscriptsSlice(slices.transcripts);
  if (transcripts) settings.transcripts = transcripts;
  const layers = parseLayersSlice(slices.layers);
  if (layers) settings.layers = layers;
  const umap = parseUmapSlice(slices.umap);
  if (umap) settings.umap = umap;
  return JSON.parse(JSON.stringify(settings)); // drops the undefined fields
}

// A preset applied to the open tissue: its slices with the preset's settings in
// place of the current ones, keeping what belongs to this tissue (the camera, the
// segmentation, and the contrast when the preset has none). `missingChannels` are
// markers the tissue doesn't have; the other layers report their own on restore.
export function applyPresetToSlices(
  current: Record<string, unknown>,
  settings: PresetSettings,
  channels: ChannelRef[],
): { slices: Record<string, unknown>; missingChannels: string[] } {
  const slices = { ...current };
  let missingChannels: string[] = [];
  if (settings.image) {
    const numberOf = new Map(channels.map((c) => [c.channel_name, c.channel_number]));
    const here = parseImageSlice(current.image);
    missingChannels = settings.image.active.filter((name) => !numberOf.has(name));
    // Applied exactly as saved. Not clamped to the channel's contrast min/max: those
    // are the image metadata's display window, not bounds (the slider widens to hold
    // any value), and clamping to them collapsed both limits onto one value.
    const contrast = settings.image.contrast
      ? (byName(settings.image.contrast, numberOf) ?? {})
      : (here?.contrast ?? {});
    const colors = byName(settings.image.colors, numberOf);
    const gamma = byName(settings.image.gamma, numberOf);
    const active = settings.image.active.flatMap((name) => numberOf.get(name) ?? []);
    // None of its markers here (another panel): keep the tissue's own image rather
    // than show none; the warning still lists them.
    if (active.length > 0 || settings.image.active.length === 0) {
      const next: ImageShareValue = {
        active,
        visibility: byName(settings.image.visibility, numberOf) ?? {},
        contrast,
        ...(colors ? { colors } : {}),
        ...(gamma ? { gamma } : {}),
        ...(here?.viewport ? { viewport: here.viewport } : {}),
      };
      slices.image = next;
    }
  }
  if (settings.cells) {
    const here = parseCellsSlice(current.cells);
    slices.cells = {
      ...settings.cells,
      ...(here?.segmentation ? { segmentation: here.segmentation } : {}),
    };
  }
  if (settings.transcripts) slices.transcripts = settings.transcripts;
  if (settings.layers) slices.layers = settings.layers;
  if (settings.umap) {
    // A preset opens the UMAP where it was saved, but never closes one that is
    // open: saved with the UMAP closed, it leaves the pane where it is. Its point
    // size and color-by (a gene, or the annotation when it has none) still apply.
    const here = parseUmapSlice(current.umap);
    slices.umap = { ...settings.umap, side: settings.umap.side ?? here?.side ?? null };
  }
  return { slices, missingChannels };
}

// What a preset's card shows.
// The Transcripts menu's names for its views (its "counts" view is Expression).
const VIEW_NAMES: Record<TranscriptsShareValue['viewType'], string> = {
  points: 'points',
  paired: 'paired',
  counts: 'expression',
  scores: 'scores',
};

export function presetSummary(preset: Preset): {
  channels: string[];
  annotation: string | null;
  genes: string[];
  // How the genes are drawn, as the Transcripts menu's View as names it.
  view: string | null;
  contrast: boolean;
  // The UMAP pane the preset opens, or null when it leaves the pane as it is.
  umap: { side: 'left' | 'right'; gene: string | null } | null;
} {
  const { image, cells, transcripts, umap } = preset.settings;
  return {
    channels: image?.active ?? [],
    annotation: cells?.annotation ?? null,
    genes: transcripts?.genes ?? [],
    view: transcripts ? VIEW_NAMES[transcripts.viewType] : null,
    contrast: !!image?.contrast,
    umap: umap?.side ? { side: umap.side, gene: umap.gene ?? null } : null,
  };
}

// ---- the share slice that marks a reload as "applying a preset" ----

export interface PresetShareValue {
  name: string;
  missingChannels: string[];
}

export function parsePresetSlice(value: unknown): PresetShareValue | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { name, missingChannels } = value as Record<string, unknown>;
  if (typeof name !== 'string') return null;
  const missing = Array.isArray(missingChannels)
    ? missingChannels.filter((c): c is string => typeof c === 'string')
    : [];
  return { name, missingChannels: missing };
}

// ---- storage (localStorage) ----
// Wrapped like the saved views: private or locked-down contexts throw, and a bad
// entry must read as "no preset", not crash.

const isPlainObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

export function getPresets(): Preset[] {
  try {
    const raw = localStorage.getItem(PRESETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is Preset =>
        isPlainObject(p) &&
        typeof p.id === 'string' &&
        typeof p.name === 'string' &&
        typeof p.savedAt === 'number' &&
        isPlainObject(p.settings),
    );
  } catch {
    return [];
  }
}

function persistPresets(presets: Preset[]): boolean {
  try {
    localStorage.setItem(PRESETS_KEY, JSON.stringify(presets));
    return true;
  } catch (err) {
    console.warn('Failed to persist presets to localStorage', err);
    return false;
  }
}

export const findPresetByName = (presets: Preset[], name: string): Preset | undefined => {
  const key = name.trim().toLowerCase();
  return presets.find((p) => p.name.toLowerCase() === key);
};

// Saves under `name`, replacing a preset of the same name (ignoring case), newest
// first. `error` says why nothing was saved.
export function savePreset(
  name: string,
  settings: PresetSettings,
): { presets: Preset[]; error?: string } {
  const trimmed = name.trim().slice(0, MAX_PRESET_NAME);
  const current = getPresets();
  if (!trimmed) return { presets: current, error: 'Give the preset a name.' };
  const replaced = findPresetByName(current, trimmed);
  const rest = current.filter((p) => p !== replaced);
  if (rest.length >= MAX_PRESETS) {
    return {
      presets: current,
      error: `You can keep up to ${MAX_PRESETS} presets. Delete one to save another.`,
    };
  }
  const entry: Preset = {
    id: replaced?.id ?? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: trimmed,
    savedAt: Date.now(),
    settings,
  };
  const next = [entry, ...rest];
  return persistPresets(next)
    ? { presets: next }
    : {
        presets: current,
        error: "Couldn't save the preset — this browser's storage for this site is full.",
      };
}

export function deletePreset(id: string): Preset[] {
  return deletePresets([id]);
}

// Removes the given presets by id ("Clear all" passes the ones it listed), so a
// preset saved in another tab since then is kept.
export function deletePresets(ids: string[]): Preset[] {
  const doomed = new Set(ids);
  const next = getPresets().filter((p) => !doomed.has(p.id));
  persistPresets(next);
  return next;
}
