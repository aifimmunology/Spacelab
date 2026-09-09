import { describe, expect, it } from 'vitest';

import type { ViewerSnapshot } from '../viewer';
import { buildChatContextSnapshot, CHAT_CONTEXT_MAX_BYTES } from './context';

describe('buildChatContextSnapshot', () => {
  it('keeps viewer context bounded and separates dataset semantics', () => {
    const viewer: ViewerSnapshot = {
      schemaVersion: 1,
      revision: 7,
      datasetUuid: 'tissue-1',
      screen: 'dataset',
      layers: { visibility: { tissue: true, cells: true, transcripts: false } },
      transcripts: {
        available: true,
        geneCount: 2,
        selectedGeneCount: 1,
        selectedGenes: ['CD3D'],
        selectedGenesTruncated: false,
        viewType: 'points',
        focusedGene: 'CD3D',
        pairedGenes: [],
        weights: {},
        zScore: false,
        pointSize: 1,
        maxPoints: 800_000,
        qScore: 30,
        heatmapOpacity: 0.8,
        gridSize: 30,
        blendedUpperBound: 100,
        loading: false,
        scoreStatus: 'idle',
      },
    };
    const result = buildChatContextSnapshot(
      viewer,
      {
        'tissue-1': {
          majorLabel: 'Tonsil 1',
          description: '',
          filterableMetadata: { species: 'Human', platform: 'Xenium 1.0' },
        },
      },
      {
        schemaVersion: 1,
        dataset: {
          id: 'tissue-1',
          label: 'Tonsil 1',
          description: 'A representative tonsil section.',
          tissue: 'Tonsil',
          cellCount: 12_345,
          spatialUnits: 'microns',
        },
        capabilities: { cells: true, roi: false },
        cells: {
          expressionGenes: { count: 2, sha256: 'abc', names: ['CD3D', 'MS4A1'] },
          expressionSemantics: { transformation: 'normalized_log1p' },
          annotations: [{ categories: { count: 2, names: ['T cell', 'B cell'] } }],
        },
        transcripts: { genes: { count: 2, names: ['CD3D', 'MS4A1'] } },
      },
    );

    expect(result.revision).toBe(7);
    expect(result.dataset).toMatchObject({
      uuid: 'tissue-1',
      label: 'Tonsil 1',
      description: 'A representative tonsil section.',
      species: 'Human',
      tissue: 'Tonsil',
      cell_count: 12_345,
      expression_transform: 'normalized_log1p',
      capabilities: ['cells'],
      gene_catalog: { count: 2, values: ['CD3D', 'MS4A1'] },
      expression_gene_catalog: { count: 2, values: ['CD3D', 'MS4A1'] },
      category_catalog: { count: 2, values: ['B cell', 'T cell'] },
    });
    expect(result.viewer.transcripts).toMatchObject({ viewType: 'points' });
  });

  it('includes gallery filters without inventing a selected dataset', () => {
    const result = buildChatContextSnapshot(
      {
        schemaVersion: 1,
        revision: 2,
        datasetUuid: null,
        screen: 'gallery',
        gallery: {
          status: 'ready',
          datasetCount: 2,
          visibleDatasetCount: 1,
          datasets: [
            { uuid: 'tissue-1', label: 'Tonsil 1' },
            { uuid: 'tissue-2', label: 'Spleen 1' },
          ],
          datasetsTruncated: false,
          activeFilters: { species: 'Human' },
          filterOptions: { species: ['Human', 'Mouse'] },
          filterOptionsTruncated: false,
        },
      },
      null,
      null,
    );

    expect(result.dataset).toBeUndefined();
    expect(result.viewer.gallery).toMatchObject({
      visibleDatasetCount: 1,
      datasets: [
        { uuid: 'tissue-1', label: 'Tonsil 1' },
        { uuid: 'tissue-2', label: 'Spleen 1' },
      ],
    });
  });

  it('accepts a bounded image snapshot when the dataset has more than 32 channels', () => {
    const channels = Array.from({ length: 64 }, (_, number) => ({
      number,
      name: `Channel ${number}`,
      active: number < 6,
      visible: true,
      isolated: false,
      contrast: [0, 100] as const,
      contrastBounds: [0, 255] as const,
      gamma: 1,
    }));
    const result = buildChatContextSnapshot(
      {
        schemaVersion: 1,
        revision: 1,
        datasetUuid: 'multiplex-1',
        screen: 'dataset',
        image: {
          ready: true,
          channelCount: 64,
          channels,
          channelsTruncated: true,
          maxActiveChannels: 6,
          viewport: null,
        },
      },
      null,
      null,
    );

    expect((result.viewer.image?.channels as unknown[] | undefined)?.length).toBe(32);
    expect(result.viewer.image).toMatchObject({ channelCount: 64, channelsTruncated: true });
  });

  it('does not mix a prior dataset sidecar into a newly selected dataset', () => {
    const result = buildChatContextSnapshot(
      {
        schemaVersion: 1,
        revision: 3,
        datasetUuid: 'dataset-b',
        screen: 'dataset',
      },
      {
        'dataset-b': {
          majorLabel: 'Dataset B',
          description: 'The newly selected tissue.',
          filterableMetadata: { species: 'Mouse' },
        },
      },
      {
        schemaVersion: 1,
        dataset: { id: 'dataset-a', label: 'Dataset A', species: 'Human' },
        transcripts: { genes: { count: 1, names: ['STALE_GENE'] } },
      },
    );

    expect(result.dataset).toMatchObject({
      uuid: 'dataset-b',
      label: 'Dataset B',
      species: 'Mouse',
    });
    expect(result.dataset?.gene_catalog).toBeUndefined();
  });

  it('fits all catalogs and viewer state under the aggregate gateway request budget', () => {
    const values = Array.from(
      { length: 5_000 },
      (_, index) => `scientific-feature-${index}-${'x'.repeat(80)}`,
    );
    const result = buildChatContextSnapshot(
      {
        schemaVersion: 1,
        revision: 9,
        datasetUuid: 'large-dataset',
        screen: 'dataset',
        gallery: {
          status: 'ready',
          datasetCount: 500,
          visibleDatasetCount: 500,
          datasets: values.slice(0, 200).map((label, index) => ({
            uuid: `dataset-${index}`,
            label,
          })),
          datasetsTruncated: true,
          activeFilters: {},
          filterOptions: { marker: values.slice(0, 50) },
          filterOptionsTruncated: true,
        },
      },
      {
        'large-dataset': {
          majorLabel: 'Large dataset',
          description: 'A deliberately oversized context fixture.',
          filterableMetadata: {},
        },
      },
      {
        schemaVersion: 1,
        dataset: {
          id: 'large-dataset',
          label: 'Large dataset',
          metadata: Object.fromEntries(
            Array.from({ length: 100 }, (_, index) => [`field-${index}`, values.slice(0, 20)]),
          ),
        },
        capabilities: { cells: true },
        cells: {
          expressionGenes: { count: 25_000, sha256: 'genes', names: values },
          annotations: [{ categories: { count: 25_000, names: values } }],
        },
        transcripts: { genes: { count: 25_000, names: values } },
        image: { channels: values.map((label) => ({ label })) },
      },
    );

    expect(new TextEncoder().encode(JSON.stringify(result)).byteLength).toBeLessThanOrEqual(
      CHAT_CONTEXT_MAX_BYTES,
    );
    expect(result.dataset?.gene_catalog?.count).toBe(25_000);
  });

  it('clamps source metadata and live names to the backend wire contract', () => {
    const long = 'x'.repeat(5_000);
    const result = buildChatContextSnapshot(
      {
        schemaVersion: 1,
        revision: 1,
        datasetUuid: 'bounded-dataset',
        screen: 'dataset',
        image: {
          ready: true,
          channelCount: 1,
          channels: [
            {
              number: 0,
              name: long,
              active: true,
              visible: true,
              isolated: false,
              contrast: [0, 1],
              contrastBounds: [0, 1],
              gamma: 1,
            },
          ],
          channelsTruncated: false,
          maxActiveChannels: 6,
          viewport: null,
        },
      },
      {
        'bounded-dataset': {
          majorLabel: long,
          description: long,
          filterableMetadata: { species: long, platform: long },
        },
      },
      null,
    );

    expect(result.dataset?.label).toHaveLength(1_000);
    expect(result.dataset?.description).toHaveLength(4_000);
    expect(result.dataset?.species).toHaveLength(256);
    expect(result.dataset?.assay).toHaveLength(256);
    const imageChannels = result.viewer.image?.channels as Array<{ name: string }> | undefined;
    expect(imageChannels?.[0]?.name).toHaveLength(256);
  });
});
