import { ROOT_URL } from '../config/constants';
import type { TissueSet } from '../components/MultiTissueLandingPage';
import type { ViewerSnapshot } from '../viewer';
import {
  parseChatContextSnapshot,
  parseJsonObject,
  type CatalogSummary,
  type ChatContextSnapshot,
  type ChatDatasetContext,
  type JsonObject,
} from './protocol';

const MAX_SIDECAR_BYTES = 2_000_000;
const MAX_CATALOG_VALUES = 5_000;
const MAX_CATALOG_BYTES = 40_000;
const MAX_VIEWER_CHANNELS = 32;
/** Leaves room under the gateway's 256 KiB body limit for an 8 KiB prompt and envelope. */
export const CHAT_CONTEXT_MAX_BYTES = 192_000;
const textEncoder = new TextEncoder();

type UnknownRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is UnknownRecord =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const stringValue = (value: unknown, maxLength = 256): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value.slice(0, maxLength) : undefined;

const stringList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value
        .filter((item): item is string => typeof item === 'string' && item.length > 0)
        .map((item) => item.slice(0, 256))
    : [];

function asJsonObject(value: object): JsonObject {
  return parseJsonObject(
    JSON.parse(
      JSON.stringify(value, (_key, item) => (typeof item === 'string' ? item.slice(0, 256) : item)),
    ),
  );
}

const jsonBytes = (value: unknown): number => textEncoder.encode(JSON.stringify(value)).byteLength;

function fitContextBudget(snapshot: ChatContextSnapshot): ChatContextSnapshot {
  if (jsonBytes(snapshot) <= CHAT_CONTEXT_MAX_BYTES) return snapshot;
  const working = JSON.parse(JSON.stringify(snapshot)) as UnknownRecord;
  const recordAt = (value: unknown): UnknownRecord | undefined =>
    isRecord(value) ? value : undefined;

  // Prefer retaining counts/digests and current scalar state. Repeatedly halve
  // the largest optional vocabulary/list until the complete context fits.
  for (
    let iteration = 0;
    iteration < 100 && jsonBytes(working) > CHAT_CONTEXT_MAX_BYTES;
    iteration += 1
  ) {
    const dataset = recordAt(working.dataset);
    const viewer = recordAt(working.viewer);
    const gallery = recordAt(viewer?.gallery);
    const image = recordAt(viewer?.image);
    const cells = recordAt(viewer?.cells);
    const transcripts = recordAt(viewer?.transcripts);
    const candidates: Array<{ values: unknown[]; mark?: () => void }> = [];
    const addArray = (value: unknown, mark?: () => void) => {
      if (Array.isArray(value) && value.length > 0) candidates.push({ values: value, mark });
    };
    for (const name of [
      'expression_gene_catalog',
      'gene_catalog',
      'category_catalog',
      'channel_catalog',
    ]) {
      addArray(recordAt(dataset?.[name])?.values);
    }
    addArray(dataset?.capabilities);
    addArray(dataset?.citations);
    addArray(gallery?.datasets, () => {
      if (gallery) gallery.datasetsTruncated = true;
    });
    const filterOptions = recordAt(gallery?.filterOptions);
    for (const value of Object.values(filterOptions ?? {})) {
      addArray(value, () => {
        if (gallery) gallery.filterOptionsTruncated = true;
      });
    }
    addArray(image?.channels, () => {
      if (image) image.channelsTruncated = true;
    });
    addArray(cells?.availableAnnotations, () => {
      if (cells) cells.annotationsTruncated = true;
    });
    addArray(cells?.categories, () => {
      if (cells) cells.categoriesTruncated = true;
    });
    addArray(transcripts?.selectedGenes, () => {
      if (transcripts) transcripts.selectedGenesTruncated = true;
    });

    if (candidates.length > 0) {
      const largest = candidates.reduce((left, right) =>
        jsonBytes(right.values) > jsonBytes(left.values) ? right : left,
      );
      largest.values.splice(Math.floor(largest.values.length / 2));
      largest.mark?.();
      continue;
    }

    const removableRecords = [
      recordAt(dataset?.metadata),
      filterOptions,
      recordAt(transcripts?.weights),
    ].filter(
      (value): value is UnknownRecord => value !== undefined && Object.keys(value).length > 0,
    );
    if (removableRecords.length > 0) {
      const largest = removableRecords.reduce((left, right) =>
        jsonBytes(right) > jsonBytes(left) ? right : left,
      );
      const key = Object.keys(largest).at(-1);
      if (key !== undefined) delete largest[key];
      if (largest === filterOptions && gallery) gallery.filterOptionsTruncated = true;
      continue;
    }
    break;
  }

  if (jsonBytes(working) <= CHAT_CONTEXT_MAX_BYTES) {
    return parseChatContextSnapshot(working);
  }

  // Required identifiers and revision still make a useful, safe fallback; all
  // large optional state can be reacquired in a later bounded capability flow.
  const dataset = recordAt(working.dataset);
  return parseChatContextSnapshot({
    revision: working.revision,
    dataset:
      dataset && typeof dataset.uuid === 'string' && typeof dataset.label === 'string'
        ? { uuid: dataset.uuid.slice(0, 1_000), label: dataset.label.slice(0, 2_000) }
        : undefined,
    viewer: {},
  });
}

function vocabulary(value: unknown): { count?: number; digest?: string; values: string[] } {
  if (!isRecord(value)) return { values: [] };
  return {
    count:
      typeof value.count === 'number' && Number.isSafeInteger(value.count) && value.count >= 0
        ? value.count
        : undefined,
    digest: stringValue(value.sha256) ?? stringValue(value.digest),
    values: stringList(value.names ?? value.values),
  };
}

function catalog(value: ReturnType<typeof vocabulary>): CatalogSummary | undefined {
  if (value.values.length === 0 && (value.count === undefined || value.count === 0))
    return undefined;
  const values: string[] = [];
  let bytes = 0;
  for (const item of value.values) {
    const itemBytes = textEncoder.encode(item).byteLength;
    if (values.length >= MAX_CATALOG_VALUES || bytes + itemBytes > MAX_CATALOG_BYTES) break;
    values.push(item);
    bytes += itemBytes;
  }
  return {
    values,
    count: value.count ?? value.values.length,
    digest: value.digest,
  };
}

function metadataString(value: string | string[] | undefined, maxLength = 256): string | undefined {
  if (Array.isArray(value)) {
    const joined = value.filter(Boolean).join(', ');
    return joined ? joined.slice(0, maxLength) : undefined;
  }
  return stringValue(value, maxLength);
}

function imageContext(viewer: ViewerSnapshot['image']): JsonObject | undefined {
  if (!viewer) return undefined;
  const channels = viewer.channels.slice(0, MAX_VIEWER_CHANNELS);
  return asJsonObject({
    ...viewer,
    channels,
    channelsTruncated: viewer.channelsTruncated || channels.length < viewer.channels.length,
  });
}

function datasetContext(
  datasetUuid: string,
  manifestEntry: TissueSet[string] | undefined,
  sidecar: UnknownRecord | null,
): ChatDatasetContext {
  const sidecarDataset = isRecord(sidecar?.dataset) ? sidecar.dataset : {};
  const sidecarCells = isRecord(sidecar?.cells) ? sidecar.cells : {};
  const sidecarTranscripts = isRecord(sidecar?.transcripts) ? sidecar.transcripts : {};
  const sidecarImage = isRecord(sidecar?.image) ? sidecar.image : {};
  const sidecarMetadata = isRecord(sidecarDataset.metadata) ? sidecarDataset.metadata : {};
  const semantics = isRecord(sidecarCells.expressionSemantics)
    ? sidecarCells.expressionSemantics
    : {};
  const filterable = manifestEntry?.filterableMetadata ?? {};

  const transcriptGenes = vocabulary(
    isRecord(sidecarTranscripts.genes) ? sidecarTranscripts.genes : undefined,
  );
  const expressionGenes = vocabulary(sidecarCells.expressionGenes);

  const annotations = Array.isArray(sidecarCells.annotations) ? sidecarCells.annotations : [];
  const categoryNames = annotations.flatMap((annotation) => {
    if (!isRecord(annotation) || !isRecord(annotation.categories)) return [];
    return vocabulary(annotation.categories).values;
  });
  const uniqueCategories = Array.from(new Set(categoryNames)).sort();

  const channels = Array.isArray(sidecarImage.channels) ? sidecarImage.channels : [];
  const channelNames = channels.flatMap((channel) =>
    isRecord(channel) && stringValue(channel.label) ? [channel.label as string] : [],
  );

  const capabilities = isRecord(sidecar?.capabilities)
    ? Object.entries(sidecar.capabilities)
        .filter(([, enabled]) => enabled === true)
        .map(([name]) => name.slice(0, 256))
    : [];

  const citationInput = Array.isArray(sidecar?.citations) ? sidecar.citations : [];
  const citations = citationInput.flatMap((citation, index) => {
    if (!isRecord(citation)) return [];
    const title = stringValue(citation.title);
    if (!title) return [];
    return [
      {
        id: stringValue(citation.id) ?? `dataset-${index}`,
        title,
        url: stringValue(citation.url),
        doi: stringValue(citation.doi),
      },
    ];
  });

  return {
    uuid: datasetUuid.slice(0, 256),
    label:
      stringValue(sidecarDataset.label, 1_000) ??
      stringValue(manifestEntry?.majorLabel, 1_000) ??
      datasetUuid.slice(0, 1_000),
    description:
      stringValue(sidecarDataset.description, 4_000) ??
      stringValue(manifestEntry?.description, 4_000),
    version: stringValue(sidecarDataset.version, 256),
    species:
      stringValue(sidecarDataset.species, 256) ??
      metadataString(filterable.species, 256) ??
      'Unknown',
    tissue:
      stringValue(sidecarDataset.tissue, 1_000) ??
      metadataString(filterable.tissueType, 1_000) ??
      'Unknown',
    assay:
      stringValue(sidecarDataset.assay, 256) ??
      metadataString(filterable.platform, 256) ??
      'Unknown',
    cell_count:
      typeof sidecarDataset.cellCount === 'number' &&
      Number.isSafeInteger(sidecarDataset.cellCount) &&
      sidecarDataset.cellCount >= 0
        ? sidecarDataset.cellCount
        : undefined,
    expression_transform: stringValue(semantics.transformation, 1_000),
    coordinate_units: stringValue(sidecarDataset.spatialUnits, 128),
    metadata: asJsonObject({ ...sidecarMetadata, ...filterable }),
    capabilities,
    expression_gene_catalog: catalog(expressionGenes),
    gene_catalog: catalog(transcriptGenes),
    category_catalog: catalog({ values: uniqueCategories, count: uniqueCategories.length }),
    channel_catalog: catalog({ values: channelNames, count: channelNames.length }),
    citations: citations.length > 0 ? citations : undefined,
  };
}

export function buildChatContextSnapshot(
  viewer: ViewerSnapshot,
  manifest: TissueSet | null,
  assistantMetadata: unknown,
): ChatContextSnapshot {
  const candidateSidecar = isRecord(assistantMetadata) ? assistantMetadata : null;
  const candidateDataset = isRecord(candidateSidecar?.dataset) ? candidateSidecar.dataset : null;
  // Dataset changes render before passive fetch effects run. Never relabel a
  // prior dataset's biological vocabulary with the newly selected UUID.
  const sidecar =
    viewer.datasetUuid && candidateDataset?.id === viewer.datasetUuid ? candidateSidecar : null;
  const snapshot: ChatContextSnapshot = {
    revision: viewer.revision,
    dataset: viewer.datasetUuid
      ? datasetContext(viewer.datasetUuid, manifest?.[viewer.datasetUuid], sidecar)
      : undefined,
    viewer: {
      gallery: viewer.gallery ? asJsonObject(viewer.gallery) : undefined,
      layers: viewer.layers ? asJsonObject(viewer.layers) : undefined,
      image: imageContext(viewer.image),
      cells: viewer.cells ? asJsonObject(viewer.cells) : undefined,
      transcripts: viewer.transcripts ? asJsonObject(viewer.transcripts) : undefined,
      viewport: viewer.image?.viewport ? asJsonObject(viewer.image.viewport) : undefined,
    },
  };
  return fitContextBudget(parseChatContextSnapshot(snapshot));
}

export async function loadAssistantMetadata(
  datasetUuid: string,
  signal?: AbortSignal,
): Promise<unknown | null> {
  const response = await fetch(
    `${ROOT_URL}/${encodeURIComponent(datasetUuid)}-spatial-viz.zarr/assistant-metadata.json`,
    { signal },
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Assistant metadata request failed (${response.status}).`);
  const declaredSize = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredSize) && declaredSize > MAX_SIDECAR_BYTES) {
    throw new Error('Assistant metadata is larger than the supported limit.');
  }
  const text = await response.text();
  if (textEncoder.encode(text).byteLength > MAX_SIDECAR_BYTES) {
    throw new Error('Assistant metadata is larger than the supported limit.');
  }
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed) || parsed.schemaVersion !== 1) {
    throw new Error('Assistant metadata has an unsupported schema version.');
  }
  if (!isRecord(parsed.dataset) || parsed.dataset.id !== datasetUuid) {
    throw new Error('Assistant metadata does not match the active dataset.');
  }
  return parsed;
}
