import { describe, expect, it } from 'vitest';
import type { ViewerActionEnvelope } from '../viewer/types';
import {
  ChatProtocolError,
  getViewerActionStaleness,
  parseChatContextSnapshot,
  parseChatStreamEvent,
  type ViewerActionType,
} from './protocol';

const eventEnvelope = {
  schema_version: '1.0',
  type: 'viewer.action.proposed',
  sequence: 3,
  timestamp: '2026-09-08T12:00:00.000Z',
  conversation_id: 'conversation-1',
  message_id: 'message-1',
  request_id: 'request-1',
};

function proposedAction(type: ViewerActionType, payload: Record<string, unknown>) {
  return {
    ...eventEnvelope,
    action: {
      action_id: `action-${type}`,
      type,
      dataset_uuid: 'dataset-1',
      base_revision: 7,
      reason: 'The requested viewer change.',
      requires_confirmation: true,
      payload,
    },
  };
}

describe('chat protocol', () => {
  it('normalizes the canonical wire action to the viewer adapter envelope', () => {
    const event = parseChatStreamEvent(
      proposedAction('image.set_contrast', {
        channel: 'DAPI',
        range: [125, 2_400],
      }),
    );

    expect(event.type).toBe('viewer.action.proposed');
    if (event.type !== 'viewer.action.proposed') throw new Error('Unexpected event type');

    // This compile-time assignment intentionally detects drift from the viewer adapter contract.
    const viewerEnvelope: ViewerActionEnvelope = event.action;
    expect(viewerEnvelope).toEqual({
      actionId: 'action-image.set_contrast',
      datasetUuid: 'dataset-1',
      baseRevision: 7,
      reason: 'The requested viewer change.',
      requiresConfirmation: true,
      action: { type: 'image.set_contrast', channel: 'DAPI', range: [125, 2_400] },
    });
  });

  it('accepts the viewer adapter camel-case envelope defensively', () => {
    const event = parseChatStreamEvent({
      ...eventEnvelope,
      action: {
        actionId: 'action-1',
        datasetUuid: null,
        baseRevision: 2,
        reason: 'Show cell outlines.',
        requiresConfirmation: true,
        action: { type: 'cells.set_style', renderAs: 'outline', opacity: 0.7 },
      },
    });

    expect(event.type).toBe('viewer.action.proposed');
    if (event.type !== 'viewer.action.proposed') throw new Error('Unexpected event type');
    expect(event.action.datasetUuid).toBeNull();
    expect(event.action.action).toEqual({
      type: 'cells.set_style',
      opacity: 0.7,
      lineWidth: undefined,
      renderAs: 'outline',
      resolution: undefined,
    });
  });

  it.each([
    ['dataset.select', { datasetUuid: 'dataset-2' }],
    ['gallery.set_filters', { filters: { species: 'Human' }, mode: 'merge' }],
    ['layers.set_visibility', { visibility: { tissue: true, cells: false } }],
    ['image.set_channels', { channels: ['DAPI', 'PanCK'] }],
    ['image.set_channel_visibility', { channel: 'DAPI', visible: false }],
    ['image.isolate_channel', { channel: null }],
    ['image.set_contrast', { channel: 'DAPI', range: [0, 1] }],
    ['image.set_gamma', { channel: 'DAPI', gamma: 1.4 }],
    ['image.set_viewport', { target: [100, 200, 0], zoom: 4 }],
    ['cells.set_annotation', { annotation: 'cell_type' }],
    ['cells.set_category_visibility', { categories: ['T cell'], visible: true }],
    ['cells.set_style', { resolution: 'high', lineWidth: 2 }],
    [
      'transcripts.configure',
      {
        genes: ['CD3D', 'MS4A1'],
        viewType: 'paired',
        pairedGenes: ['CD3D', 'MS4A1'],
        weights: { CD3D: 1, MS4A1: -1 },
        zScore: true,
      },
    ],
    ['transcripts.calculate_score', {}],
  ] satisfies [ViewerActionType, Record<string, unknown>][])('validates %s', (type, payload) => {
    const event = parseChatStreamEvent(proposedAction(type, payload));
    expect(event.type).toBe('viewer.action.proposed');
    if (event.type === 'viewer.action.proposed') expect(event.action.action.type).toBe(type);
  });

  it('rejects malformed, unsupported, and non-confirmed viewer actions', () => {
    expect(() =>
      parseChatStreamEvent(proposedAction('image.set_gamma', { channel: 'DAPI' })),
    ).toThrow(ChatProtocolError);
    expect(() =>
      parseChatStreamEvent({
        ...proposedAction('transcripts.configure', { pairedGenes: ['CD3D'] }),
      }),
    ).toThrow('Expected exactly two strings');
    expect(() =>
      parseChatStreamEvent({
        ...eventEnvelope,
        action: {
          action_id: 'unsafe-action',
          type: 'layers.set_visibility',
          base_revision: 7,
          reason: 'Unsafe',
          requires_confirmation: false,
          payload: { visibility: { tissue: false } },
        },
      }),
    ).toThrow('must require explicit confirmation');
  });

  it('validates context and detects dataset or revision drift', () => {
    const context = parseChatContextSnapshot({
      revision: 8,
      dataset: {
        uuid: 'dataset-1',
        label: 'Lung section',
        species: 'Human',
        gene_catalog: { values: ['EPCAM'], count: 500, digest: 'abc' },
      },
      viewer: { layers: { cells: true }, viewport: { zoom: 3 } },
    });
    const event = parseChatStreamEvent(
      proposedAction('cells.set_annotation', { annotation: null }),
    );
    if (event.type !== 'viewer.action.proposed') throw new Error('Unexpected event type');

    expect(getViewerActionStaleness(event.action, context)).toEqual({
      stale: true,
      reason: 'The viewer changed after this action was proposed.',
    });
    expect(
      getViewerActionStaleness(
        { ...event.action, baseRevision: 8, datasetUuid: 'another-dataset' },
        context,
      ),
    ).toEqual({ stale: true, reason: 'The action was proposed for a different dataset.' });
  });
});
