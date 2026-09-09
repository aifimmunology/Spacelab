import { describe, expect, it, vi } from 'vitest';

// The pure action-policy helpers live beside the hook that consumes them. Deck's
// WebGPU modules are browser-only, so keep them out of this Node unit test.
vi.mock('@deck.gl/layers', () => ({
  ScatterplotLayer: class {},
  SolidPolygonLayer: class {},
}));
vi.mock('@deck.gl/aggregation-layers', () => ({ HeatmapLayer: class {} }));

import {
  MAX_ASSISTANT_SCORE_GENES,
  requireAssistantScoreGeneCount,
  scoreConfigurationRequiresCalculation,
  transcriptConfigurationSupportsUndo,
} from './TranscriptsLayer';

describe('assistant transcript score actions', () => {
  it('calculates when a configuration enters scores mode', () => {
    expect(
      scoreConfigurationRequiresCalculation({
        requested: false,
        nextViewType: 'scores',
        currentViewType: 'points',
        hasScore: false,
        nextInputKey: 'new-panel',
        currentInputKey: 'old-panel',
      }),
    ).toBe(true);
  });

  it('recalculates changed score inputs but not score-neutral settings', () => {
    expect(
      scoreConfigurationRequiresCalculation({
        requested: false,
        nextViewType: 'scores',
        currentViewType: 'scores',
        hasScore: true,
        nextInputKey: 'new-panel',
        currentInputKey: 'old-panel',
      }),
    ).toBe(true);
    expect(
      scoreConfigurationRequiresCalculation({
        requested: false,
        nextViewType: 'scores',
        currentViewType: 'scores',
        hasScore: true,
        nextInputKey: 'same-panel',
        currentInputKey: 'same-panel',
      }),
    ).toBe(false);
  });

  it('bounds assistant-triggered score panels', () => {
    expect(() =>
      requireAssistantScoreGeneCount(
        Array.from({ length: MAX_ASSISTANT_SCORE_GENES }, (_, i) => `${i}`),
      ),
    ).not.toThrow();
    expect(() =>
      requireAssistantScoreGeneCount(
        Array.from({ length: MAX_ASSISTANT_SCORE_GENES + 1 }, (_, i) => `${i}`),
      ),
    ).toThrow(/limited to 20 genes/);
  });

  it('does not advertise undo across expression-overlay transitions', () => {
    const supportsUndo = (
      currentViewType: 'points' | 'counts',
      nextViewType: 'points' | 'counts',
    ) =>
      transcriptConfigurationSupportsUndo({
        calculatesScore: false,
        currentViewType,
        nextViewType,
        previousGeneCount: 1,
        previousWeightCount: 0,
      });

    expect(supportsUndo('points', 'counts')).toBe(false);
    expect(supportsUndo('counts', 'points')).toBe(false);
    expect(supportsUndo('points', 'points')).toBe(true);
    expect(supportsUndo('counts', 'counts')).toBe(true);
  });
});
