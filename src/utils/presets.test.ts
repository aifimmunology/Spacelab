import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  MAX_PRESETS,
  PRESETS_KEY,
  type ChannelRef,
  applyPresetToSlices,
  deletePreset,
  deletePresets,
  getPresets,
  parsePresetSlice,
  presetFromSlices,
  presetSummary,
  savePreset,
} from './presets';
import { parseImageSlice } from './shareState';

// Tissue A numbers its markers one way, tissue B another, and lacks CD8.
const TISSUE_A: ChannelRef[] = [
  { channel_number: 0, channel_name: 'DAPI' },
  { channel_number: 1, channel_name: 'CD45' },
  { channel_number: 2, channel_name: 'CD8' },
];
const TISSUE_B: ChannelRef[] = [
  { channel_number: 0, channel_name: 'CD45' },
  { channel_number: 5, channel_name: 'DAPI' },
];

const sliceA = {
  image: {
    active: [0, 2, 1],
    visibility: { 0: true, 1: false, 2: true },
    contrast: { 0: [10, 4000], 1: [5, 200], 2: [0, 1000] },
    colors: { 1: [255, 0, 0] },
    gamma: { 0: 1.5 },
    viewport: { target: [1, 2], zoom: 3 },
  },
  cells: { annotation: 'label_L1', hidden: ['B cell'], opacity: 0.4, segmentation: 'seg/a' },
  transcripts: { genes: ['CD3E', 'MS4A1'], viewType: 'points' },
  layers: { cells: false },
};

describe('presetFromSlices', () => {
  it('keys the image settings by channel name and drops what belongs to one tissue', () => {
    const p = presetFromSlices(sliceA, TISSUE_A, true);
    expect(p.image).toEqual({
      active: ['DAPI', 'CD8', 'CD45'],
      visibility: { DAPI: true, CD45: false, CD8: true },
      contrast: { DAPI: [10, 4000], CD45: [5, 200], CD8: [0, 1000] },
      colors: { CD45: [255, 0, 0] },
      gamma: { DAPI: 1.5 },
    });
    expect(p.cells).toEqual({ annotation: 'label_L1', hidden: ['B cell'], opacity: 0.4 });
    expect(p.transcripts?.genes).toEqual(['CD3E', 'MS4A1']);
    expect(p.layers).toEqual({ cells: false });
  });

  it('carries custom gene groups by gene name, and applies them over the current slices', () => {
    const groups = [['T cells', ['CD3E', 'CD4']]];
    const p = presetFromSlices(
      { transcripts: { genes: ['CD3E'], viewType: 'points', groups } },
      TISSUE_A,
      false,
    );
    expect(p.transcripts?.groups).toEqual(groups);
    const { slices } = applyPresetToSlices({}, p, TISSUE_A);
    expect((slices.transcripts as { groups?: unknown }).groups).toEqual(groups);
  });

  it('leaves contrast out unless asked', () => {
    expect(presetFromSlices(sliceA, TISSUE_A, false).image?.contrast).toBeUndefined();
  });

  it('skips a slice that fails its guard', () => {
    const p = presetFromSlices({ ...sliceA, cells: { annotation: 7 } }, TISSUE_A, true);
    expect(p.cells).toBeUndefined();
  });
});

describe('applyPresetToSlices', () => {
  const preset = presetFromSlices(sliceA, TISSUE_A, true);
  const currentB = {
    image: {
      active: [5],
      visibility: { 5: true },
      contrast: { 5: [1, 99] },
      viewport: { zoom: -2 },
    },
    cells: { annotation: null, hidden: [], segmentation: 'seg/b' },
  };

  it("maps markers onto the other tissue's numbers and reports the missing ones", () => {
    const { slices, missingChannels } = applyPresetToSlices(currentB, preset, TISSUE_B);
    const image = parseImageSlice(slices.image);
    expect(image?.active).toEqual([5, 0]); // DAPI, CD45; CD8 is missing
    expect(image?.visibility).toEqual({ 5: true, 0: false });
    expect(image?.colors).toEqual({ 0: [255, 0, 0] });
    expect(image?.gamma).toEqual({ 5: 1.5 });
    expect(missingChannels).toEqual(['CD8']);
  });

  it('applies contrast exactly as saved and keeps the camera and segmentation', () => {
    const { slices } = applyPresetToSlices(currentB, preset, TISSUE_B);
    const image = parseImageSlice(slices.image);
    // Not squeezed into a channel's metadata window (a brightfield window whose min sat
    // above the saved limits once collapsed both onto one value).
    expect(image?.contrast).toEqual({ 5: [10, 4000], 0: [5, 200] });
    expect(image?.viewport).toEqual({ zoom: -2 });
    expect((slices.cells as { segmentation?: string }).segmentation).toBe('seg/b');
  });

  it("keeps the tissue's own contrast when the preset has none", () => {
    const noContrast = presetFromSlices(sliceA, TISSUE_A, false);
    const { slices } = applyPresetToSlices(currentB, noContrast, TISSUE_B);
    expect(parseImageSlice(slices.image)?.contrast).toEqual({ 5: [1, 99] });
  });

  it("keeps the tissue's own image when none of the preset's markers are here", () => {
    const other: ChannelRef[] = [{ channel_number: 0, channel_name: 'H&E' }];
    const { slices, missingChannels } = applyPresetToSlices(currentB, preset, other);
    expect(slices.image).toBe(currentB.image);
    expect(missingChannels).toEqual(['DAPI', 'CD8', 'CD45']);
  });

  it('leaves layers the preset has no settings for as they are', () => {
    const { slices } = applyPresetToSlices(currentB, { layers: { tissue: false } }, TISSUE_B);
    expect(slices.image).toBe(currentB.image);
    expect(slices.layers).toEqual({ tissue: false });
  });
});

describe('presetSummary and parsePresetSlice', () => {
  it('summarizes what a card shows', () => {
    const summary = presetSummary({
      id: 'x',
      name: 'n',
      savedAt: 0,
      settings: presetFromSlices(sliceA, TISSUE_A, false),
    });
    expect(summary).toEqual({
      channels: ['DAPI', 'CD8', 'CD45'],
      annotation: 'label_L1',
      genes: ['CD3E', 'MS4A1'],
      view: 'points',
      contrast: false,
      umap: null,
    });
  });

  it('validates the preset slice', () => {
    expect(parsePresetSlice({ name: 'a', missingChannels: ['x', 3] })).toEqual({
      name: 'a',
      missingChannels: ['x'],
    });
    expect(parsePresetSlice({ name: 3 })).toBeNull();
    expect(parsePresetSlice('a')).toBeNull();
  });
});

describe('preset storage', () => {
  let store: Record<string, string>;
  beforeEach(() => {
    store = {};
    (globalThis as any).localStorage = {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => {
        store[k] = v;
      },
      removeItem: (k: string) => {
        delete store[k];
      },
    };
  });
  afterEach(() => {
    delete (globalThis as any).localStorage;
  });

  it('saves newest first and replaces a preset of the same name', () => {
    savePreset('Immune', {});
    savePreset('Stroma', {});
    const { presets } = savePreset(' immune ', { layers: { cells: false } });
    expect(presets.map((p) => p.name)).toEqual(['immune', 'Stroma']);
    expect(presets[0].settings).toEqual({ layers: { cells: false } });
    expect(getPresets()).toHaveLength(2);
  });

  it('refuses an empty name and a full list', () => {
    expect(savePreset('  ', {}).error).toBeTruthy();
    for (let i = 0; i < MAX_PRESETS; i++) savePreset(`p${i}`, {});
    const full = savePreset('one more', {});
    expect(full.error).toMatch(/up to/);
    expect(getPresets()).toHaveLength(MAX_PRESETS);
  });

  it('deletes by id', () => {
    const { presets } = savePreset('a', {});
    expect(deletePreset(presets[0].id)).toEqual([]);
  });

  it('clears only the presets it is given', () => {
    savePreset('a', {});
    const { presets } = savePreset('b', {});
    savePreset('c', {}); // saved after the list was shown
    expect(deletePresets(presets.map((p) => p.id)).map((p) => p.name)).toEqual(['c']);
  });

  it('reads a malformed store as empty and drops bad entries', () => {
    store[PRESETS_KEY] = 'not json';
    expect(getPresets()).toEqual([]);
    store[PRESETS_KEY] = JSON.stringify([
      { id: 'a' },
      { id: 'b', name: 'B', savedAt: 1, settings: {} },
    ]);
    expect(getPresets().map((p) => p.id)).toEqual(['b']);
  });

  it('reports a failed write', () => {
    (globalThis as any).localStorage.setItem = () => {
      throw new Error('quota');
    };
    expect(savePreset('a', {}).error).toMatch(/full/);
  });
});

describe('presets and the UMAP pane', () => {
  const withUmap = (umap: unknown) => presetFromSlices({ umap }, [], false);

  it('saves where the UMAP is, its point size and its color-by gene', () => {
    expect(withUmap({ side: 'left', pointSize: 3, gene: 'CD3E' }).umap).toEqual({
      side: 'left',
      pointSize: 3,
      gene: 'CD3E',
    });
  });

  it('opens the UMAP where the preset had it', () => {
    const { slices } = applyPresetToSlices(
      { umap: { side: null } },
      withUmap({ side: 'right' }),
      [],
    );
    expect(slices.umap).toEqual({ side: 'right' });
  });

  it('never closes an open UMAP, but still applies its color-by and point size', () => {
    const { slices } = applyPresetToSlices(
      { umap: { side: 'left', gene: 'MS4A1', pointSize: 5 } },
      withUmap({ side: null }),
      [],
    );
    // the preset colors by the annotation (no gene) at the default size
    expect(slices.umap).toEqual({ side: 'left' });
  });
});
