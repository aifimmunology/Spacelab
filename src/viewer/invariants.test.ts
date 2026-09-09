import { describe, expect, it } from 'vitest';

import {
  assertViewerActionEnvelope,
  boundedSearch,
  resolveUniqueName,
  ViewerInvariantError,
} from './invariants';

describe('viewer runtime invariants', () => {
  it('accepts a well-formed proposed action envelope', () => {
    const value: unknown = {
      actionId: 'proposal-1',
      datasetUuid: 'dataset-1',
      baseRevision: 3,
      reason: 'Compare two markers',
      requiresConfirmation: true,
      action: { type: 'image.set_channels', channels: ['DAPI', 'CD3'] },
    };

    expect(() => assertViewerActionEnvelope(value)).not.toThrow();
  });

  it.each([
    [{ type: 'image.set_gamma', channel: 'DAPI', gamma: 0 }],
    [{ type: 'cells.set_style', opacity: 2 }],
    [{ type: 'transcripts.configure', pairedGenes: ['A', 'A'] }],
    [{ type: 'transcripts.configure', weights: { GeneA: 0 } }],
    [{ type: 'transcripts.configure', weights: { GeneA: -1 } }],
    [{ type: 'image.set_viewport' }],
  ])('rejects unsafe action payload %j', (action) => {
    expect(() =>
      assertViewerActionEnvelope({
        actionId: 'bad',
        datasetUuid: 'dataset-1',
        baseRevision: 0,
        reason: '',
        requiresConfirmation: false,
        action,
      }),
    ).toThrow(ViewerInvariantError);
  });

  it('resolves names case-insensitively only when the result is unique', () => {
    expect(resolveUniqueName('dapi', ['DAPI', 'CD3'], 'Channel')).toBe('DAPI');
    expect(() => resolveUniqueName('genea', ['GeneA', 'GENEA'], 'Gene')).toThrowError(
      expect.objectContaining({ code: 'ambiguous_name' }),
    );
    expect(() => resolveUniqueName('missing', ['GeneA'], 'Gene')).toThrowError(
      expect.objectContaining({ code: 'unknown_name' }),
    );
  });

  it('returns bounded capability matches without copying the full source list', () => {
    const result = boundedSearch('genes', ['Actb', 'Acta2', 'Gapdh', 'Actg1'], 'act', 2);
    expect(result).toEqual({
      kind: 'genes',
      total: 3,
      matches: ['Actb', 'Acta2'],
      truncated: true,
    });
  });
});
