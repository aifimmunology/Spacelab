export const CHAT_SCHEMA_VERSION = '1.0' as const;

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export type JsonObject = { [key: string]: JsonValue };

export interface CatalogSummary {
  values?: string[];
  count?: number;
  digest?: string;
}

export interface DatasetCitation {
  id: string;
  title: string;
  url?: string;
  doi?: string;
}

export interface ChatDatasetContext {
  uuid: string;
  label: string;
  description?: string;
  version?: string;
  species?: string;
  tissue?: string;
  assay?: string;
  cell_count?: number;
  expression_transform?: string;
  coordinate_units?: string;
  metadata?: JsonObject;
  capabilities?: string[];
  /** Genes with per-cell values in cells/X (counts/scores), distinct from transcript positions. */
  expression_gene_catalog?: CatalogSummary;
  gene_catalog?: CatalogSummary;
  category_catalog?: CatalogSummary;
  channel_catalog?: CatalogSummary;
  citations?: DatasetCitation[];
}

export interface ChatViewerContext {
  gallery?: JsonObject;
  layers?: JsonObject;
  image?: JsonObject;
  cells?: JsonObject;
  transcripts?: JsonObject;
  viewport?: JsonObject;
}

export interface ChatContextSnapshot {
  revision: number;
  dataset?: ChatDatasetContext;
  viewer: ChatViewerContext;
}

export interface ChatRequest {
  schema_version: typeof CHAT_SCHEMA_VERSION;
  conversation_id?: string;
  message_id?: string;
  text: string;
  context: ChatContextSnapshot;
}

export type ChatEventType =
  | 'run.started'
  | 'assistant.delta'
  | 'tool.started'
  | 'tool.completed'
  | 'citation'
  | 'artifact.ready'
  | 'viewer.action.proposed'
  | 'assistant.completed'
  | 'error';

export interface ChatEventEnvelope {
  schema_version: typeof CHAT_SCHEMA_VERSION;
  type: ChatEventType;
  sequence: number;
  timestamp: string;
  conversation_id: string;
  message_id: string;
  request_id: string;
}

export interface RunStartedEvent extends ChatEventEnvelope {
  type: 'run.started';
}

export interface AssistantDeltaEvent extends ChatEventEnvelope {
  type: 'assistant.delta';
  delta: string;
}

export type ToolStatus = 'started' | 'completed' | 'failed';

export interface ToolEventDetail {
  name: string;
  call_id: string;
  status: ToolStatus;
  summary?: string;
}

export interface ToolStartedEvent extends ChatEventEnvelope {
  type: 'tool.started';
  tool: ToolEventDetail;
}

export interface ToolCompletedEvent extends ChatEventEnvelope {
  type: 'tool.completed';
  tool: ToolEventDetail;
}

export type ProvenanceKind = 'current_dataset' | 'reference_atlas' | 'literature';

export interface ChatCitation {
  id: string;
  provenance: ProvenanceKind;
  title: string;
  url?: string;
  locator?: string;
  excerpt?: string;
}

export interface CitationEvent extends ChatEventEnvelope {
  type: 'citation';
  citation: ChatCitation;
}

export interface ChatArtifact {
  id: string;
  kind: string;
  title: string;
  url?: string;
  data?: JsonValue;
  mime_type?: string;
  description?: string;
  provenance?: ProvenanceKind;
}

export interface ArtifactReadyEvent extends ChatEventEnvelope {
  type: 'artifact.ready';
  artifact: ChatArtifact;
}

export const VIEWER_ACTION_TYPES = [
  'dataset.select',
  'gallery.set_filters',
  'layers.set_visibility',
  'image.set_channels',
  'image.set_channel_visibility',
  'image.isolate_channel',
  'image.set_contrast',
  'image.set_gamma',
  'image.set_viewport',
  'cells.set_annotation',
  'cells.set_category_visibility',
  'cells.set_style',
  'transcripts.configure',
  'transcripts.calculate_score',
] as const;

export type ViewerActionType = (typeof VIEWER_ACTION_TYPES)[number];

export type ViewerLayerName = 'tissue' | 'cells' | 'transcripts';
export type CellsRenderAs = 'solid' | 'outline';
export type CellsResolution = 'auto' | 'low' | 'medium' | 'high';
export type TranscriptsViewType = 'points' | 'heatmap' | 'paired' | 'counts' | 'scores';

/** Structurally matches the spatial viewer adapter's `ViewerAction` union. */
export type ViewerCommand =
  | { type: 'dataset.select'; datasetUuid: string }
  | { type: 'gallery.set_filters'; filters: Record<string, string>; mode?: 'replace' | 'merge' }
  | {
      type: 'layers.set_visibility';
      visibility: Partial<Record<ViewerLayerName, boolean>>;
    }
  | { type: 'image.set_channels'; channels: string[] }
  | { type: 'image.set_channel_visibility'; channel: string; visible: boolean }
  | { type: 'image.isolate_channel'; channel: string | null }
  | { type: 'image.set_contrast'; channel: string; range: [number, number] }
  | { type: 'image.set_gamma'; channel: string; gamma: number }
  | {
      type: 'image.set_viewport';
      target?: [number, number] | [number, number, number];
      zoom?: number;
    }
  | { type: 'cells.set_annotation'; annotation: string | null }
  | { type: 'cells.set_category_visibility'; categories: string[]; visible: boolean }
  | {
      type: 'cells.set_style';
      opacity?: number;
      lineWidth?: number;
      renderAs?: CellsRenderAs;
      resolution?: CellsResolution;
    }
  | {
      type: 'transcripts.configure';
      genes?: string[];
      viewType?: TranscriptsViewType;
      focusedGene?: string | null;
      pairedGenes?: [string, string];
      weights?: Record<string, number>;
      zScore?: boolean;
      pointSize?: number;
      maxPoints?: number;
      qScore?: number;
      heatmapOpacity?: number;
      gridSize?: number;
      blendedUpperBound?: number;
      calculateScore?: boolean;
    }
  | { type: 'transcripts.calculate_score' };

export interface ViewerAction {
  actionId: string;
  datasetUuid: string | null;
  baseRevision: number;
  reason: string;
  requiresConfirmation: boolean;
  action: ViewerCommand;
}

export interface ViewerActionProposedEvent extends ChatEventEnvelope {
  type: 'viewer.action.proposed';
  action: ViewerAction;
}

export type FinishReason = 'stop' | 'cancelled' | 'error';

export interface AssistantCompletedEvent extends ChatEventEnvelope {
  type: 'assistant.completed';
  content: string;
  finish_reason: FinishReason;
}

export interface ChatErrorDetail {
  code: string;
  message: string;
  retryable: boolean;
}

export interface ErrorEvent extends ChatEventEnvelope {
  type: 'error';
  error: ChatErrorDetail;
}

export type ChatStreamEvent =
  | RunStartedEvent
  | AssistantDeltaEvent
  | ToolStartedEvent
  | ToolCompletedEvent
  | CitationEvent
  | ArtifactReadyEvent
  | ViewerActionProposedEvent
  | AssistantCompletedEvent
  | ErrorEvent;

export type ViewerActionResultStatus = 'applied' | 'rejected' | 'failed' | 'stale';

export interface ViewerActionResultRequest {
  action_id: string;
  status: ViewerActionResultStatus;
  new_revision?: number;
  message?: string;
}

export interface ChatSession {
  conversation_id: string;
  expires_at: string;
}

export interface ChatHealth {
  ok: boolean;
  [key: string]: JsonValue;
}

export class ChatProtocolError extends Error {
  readonly path: string;

  constructor(message: string, path = '$') {
    super(`${message} at ${path}`);
    this.name = 'ChatProtocolError';
    this.path = path;
  }
}

type UnknownRecord = Record<string, unknown>;

function record(value: unknown, path: string): UnknownRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ChatProtocolError('Expected an object', path);
  }
  return value as UnknownRecord;
}

function requiredString(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ChatProtocolError('Expected a non-empty string', path);
  }
  return value;
}

function optionalString(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined;
  return requiredString(value, path);
}

function nullableString(value: unknown, path: string): string | null {
  if (value === null) return null;
  return requiredString(value, path);
}

function optionalNullableString(value: unknown, path: string): string | null | undefined {
  if (value === undefined) return undefined;
  return nullableString(value, path);
}

function integer(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new ChatProtocolError('Expected a non-negative safe integer', path);
  }
  return value;
}

function finiteNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ChatProtocolError('Expected a finite number', path);
  }
  return value;
}

function optionalNumber(value: unknown, path: string): number | undefined {
  return value === undefined ? undefined : finiteNumber(value, path);
}

function boolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') throw new ChatProtocolError('Expected a boolean', path);
  return value;
}

function strings(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new ChatProtocolError('Expected an array of strings', path);
  }
  return [...value];
}

function stringArray(value: unknown, path: string): string[] | undefined {
  return value === undefined ? undefined : strings(value, path);
}

function stringPair(value: unknown, path: string): [string, string] {
  const parsed = strings(value, path);
  if (parsed.length !== 2) throw new ChatProtocolError('Expected exactly two strings', path);
  return [parsed[0], parsed[1]];
}

function numberTuple(
  value: unknown,
  lengths: readonly number[],
  path: string,
): [number, number] | [number, number, number] {
  if (!Array.isArray(value) || !lengths.includes(value.length)) {
    throw new ChatProtocolError(`Expected ${lengths.join(' or ')} numbers`, path);
  }
  const parsed = value.map((item, index) => finiteNumber(item, `${path}[${index}]`));
  return parsed as [number, number] | [number, number, number];
}

function stringRecord(value: unknown, path: string): Record<string, string> {
  const input = record(value, path);
  return Object.fromEntries(
    Object.entries(input).map(([key, item]) => [key, requiredString(item, `${path}.${key}`)]),
  );
}

function numberRecord(value: unknown, path: string): Record<string, number> {
  const input = record(value, path);
  return Object.fromEntries(
    Object.entries(input).map(([key, item]) => [key, finiteNumber(item, `${path}.${key}`)]),
  );
}

function jsonValue(value: unknown, path: string): JsonValue {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => jsonValue(item, `${path}[${index}]`));
  }
  const input = record(value, path);
  return Object.fromEntries(
    Object.entries(input).map(([key, item]) => [key, jsonValue(item, `${path}.${key}`)]),
  );
}

function jsonObject(value: unknown, path: string): JsonObject {
  return jsonValue(record(value, path), path) as JsonObject;
}

export function parseJsonObject(value: unknown, path = '$'): JsonObject {
  return jsonObject(value, path);
}

function optionalJsonObject(value: unknown, path: string): JsonObject | undefined {
  return value === undefined ? undefined : jsonObject(value, path);
}

function catalog(value: unknown, path: string): CatalogSummary | undefined {
  if (value === undefined) return undefined;
  const input = record(value, path);
  return {
    values: stringArray(input.values, `${path}.values`),
    count: input.count === undefined ? undefined : integer(input.count, `${path}.count`),
    digest: optionalString(input.digest, `${path}.digest`),
  };
}

function datasetCitations(value: unknown, path: string): DatasetCitation[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new ChatProtocolError('Expected an array', path);
  return value.map((item, index) => {
    const itemPath = `${path}[${index}]`;
    const input = record(item, itemPath);
    return {
      id: requiredString(input.id, `${itemPath}.id`),
      title: requiredString(input.title, `${itemPath}.title`),
      url: optionalString(input.url, `${itemPath}.url`),
      doi: optionalString(input.doi, `${itemPath}.doi`),
    };
  });
}

function datasetContext(value: unknown, path: string): ChatDatasetContext | undefined {
  if (value === undefined) return undefined;
  const input = record(value, path);
  return {
    uuid: requiredString(input.uuid, `${path}.uuid`),
    label: requiredString(input.label, `${path}.label`),
    description: optionalString(input.description, `${path}.description`),
    version: optionalString(input.version, `${path}.version`),
    species: optionalString(input.species, `${path}.species`),
    tissue: optionalString(input.tissue, `${path}.tissue`),
    assay: optionalString(input.assay, `${path}.assay`),
    cell_count:
      input.cell_count === undefined ? undefined : integer(input.cell_count, `${path}.cell_count`),
    expression_transform: optionalString(
      input.expression_transform,
      `${path}.expression_transform`,
    ),
    coordinate_units: optionalString(input.coordinate_units, `${path}.coordinate_units`),
    metadata: optionalJsonObject(input.metadata, `${path}.metadata`),
    capabilities: stringArray(input.capabilities, `${path}.capabilities`),
    expression_gene_catalog: catalog(
      input.expression_gene_catalog,
      `${path}.expression_gene_catalog`,
    ),
    gene_catalog: catalog(input.gene_catalog, `${path}.gene_catalog`),
    category_catalog: catalog(input.category_catalog, `${path}.category_catalog`),
    channel_catalog: catalog(input.channel_catalog, `${path}.channel_catalog`),
    citations: datasetCitations(input.citations, `${path}.citations`),
  };
}

export function parseChatContextSnapshot(value: unknown): ChatContextSnapshot {
  const input = record(value, '$.context');
  const viewer = record(input.viewer, '$.context.viewer');
  return {
    revision: integer(input.revision, '$.context.revision'),
    dataset: datasetContext(input.dataset, '$.context.dataset'),
    viewer: {
      gallery: optionalJsonObject(viewer.gallery, '$.context.viewer.gallery'),
      layers: optionalJsonObject(viewer.layers, '$.context.viewer.layers'),
      image: optionalJsonObject(viewer.image, '$.context.viewer.image'),
      cells: optionalJsonObject(viewer.cells, '$.context.viewer.cells'),
      transcripts: optionalJsonObject(viewer.transcripts, '$.context.viewer.transcripts'),
      viewport: optionalJsonObject(viewer.viewport, '$.context.viewer.viewport'),
    },
  };
}

export function parseChatRequest(value: unknown): ChatRequest {
  const input = record(value, '$');
  const schemaVersion = requiredString(input.schema_version, '$.schema_version');
  if (schemaVersion !== CHAT_SCHEMA_VERSION) {
    throw new ChatProtocolError(
      `Unsupported schema version "${schemaVersion}"`,
      '$.schema_version',
    );
  }
  return {
    schema_version: CHAT_SCHEMA_VERSION,
    conversation_id: optionalString(input.conversation_id, '$.conversation_id'),
    message_id: optionalString(input.message_id, '$.message_id'),
    text: requiredString(input.text, '$.text'),
    context: parseChatContextSnapshot(input.context),
  };
}

function envelope(input: UnknownRecord): Omit<ChatEventEnvelope, 'type'> {
  const schemaVersion = requiredString(input.schema_version, '$.schema_version');
  if (schemaVersion !== CHAT_SCHEMA_VERSION) {
    throw new ChatProtocolError(
      `Unsupported schema version "${schemaVersion}"`,
      '$.schema_version',
    );
  }
  return {
    schema_version: CHAT_SCHEMA_VERSION,
    sequence: integer(input.sequence, '$.sequence'),
    timestamp: requiredString(input.timestamp, '$.timestamp'),
    conversation_id: requiredString(input.conversation_id, '$.conversation_id'),
    message_id: requiredString(input.message_id, '$.message_id'),
    request_id: requiredString(input.request_id, '$.request_id'),
  };
}

function toolDetail(value: unknown): ToolEventDetail {
  const input = record(value, '$.tool');
  const status = requiredString(input.status, '$.tool.status');
  if (status !== 'started' && status !== 'completed' && status !== 'failed') {
    throw new ChatProtocolError(`Unsupported tool status "${status}"`, '$.tool.status');
  }
  return {
    name: requiredString(input.name, '$.tool.name'),
    call_id: requiredString(input.call_id, '$.tool.call_id'),
    status,
    summary: optionalString(input.summary, '$.tool.summary'),
  };
}

function citation(value: unknown): ChatCitation {
  const input = record(value, '$.citation');
  const provenance = provenanceKind(input.provenance, '$.citation.provenance');
  return {
    id: requiredString(input.id, '$.citation.id'),
    provenance,
    title: requiredString(input.title, '$.citation.title'),
    url: optionalString(input.url, '$.citation.url'),
    locator: optionalString(input.locator, '$.citation.locator'),
    excerpt: optionalString(input.excerpt, '$.citation.excerpt'),
  };
}

function provenanceKind(value: unknown, path: string): ProvenanceKind {
  const provenance = requiredString(value, path);
  if (
    provenance !== 'current_dataset' &&
    provenance !== 'reference_atlas' &&
    provenance !== 'literature'
  ) {
    throw new ChatProtocolError(`Unsupported provenance "${provenance}"`, path);
  }
  return provenance;
}

function artifact(value: unknown): ChatArtifact {
  const input = record(value, '$.artifact');
  const parsedProvenance =
    input.provenance === undefined
      ? undefined
      : provenanceKind(input.provenance, '$.artifact.provenance');
  return {
    id: requiredString(input.id, '$.artifact.id'),
    kind: requiredString(input.kind, '$.artifact.kind'),
    title: requiredString(input.title, '$.artifact.title'),
    url: optionalString(input.url, '$.artifact.url'),
    data: input.data === undefined ? undefined : jsonValue(input.data, '$.artifact.data'),
    mime_type: optionalString(input.mime_type, '$.artifact.mime_type'),
    description: optionalString(input.description, '$.artifact.description'),
    provenance: parsedProvenance,
  };
}

function viewerActionType(value: unknown, path: string): ViewerActionType {
  const actionType = requiredString(value, path);
  if (!(VIEWER_ACTION_TYPES as readonly string[]).includes(actionType)) {
    throw new ChatProtocolError(`Unsupported viewer action type "${actionType}"`, path);
  }
  return actionType as ViewerActionType;
}

function viewerCommand(type: ViewerActionType, input: UnknownRecord, path: string): ViewerCommand {
  switch (type) {
    case 'dataset.select':
      return {
        type,
        datasetUuid: requiredString(input.datasetUuid, `${path}.datasetUuid`),
      };
    case 'gallery.set_filters': {
      const mode = optionalString(input.mode, `${path}.mode`);
      if (mode !== undefined && mode !== 'replace' && mode !== 'merge') {
        throw new ChatProtocolError(`Unsupported filter mode "${mode}"`, `${path}.mode`);
      }
      return {
        type,
        filters: stringRecord(input.filters, `${path}.filters`),
        mode,
      };
    }
    case 'layers.set_visibility': {
      const value = record(input.visibility, `${path}.visibility`);
      const visibility: Partial<Record<ViewerLayerName, boolean>> = {};
      for (const [layer, visible] of Object.entries(value)) {
        if (layer !== 'tissue' && layer !== 'cells' && layer !== 'transcripts') {
          throw new ChatProtocolError(`Unsupported viewer layer "${layer}"`, `${path}.visibility`);
        }
        visibility[layer] = boolean(visible, `${path}.visibility.${layer}`);
      }
      return { type, visibility };
    }
    case 'image.set_channels':
      return { type, channels: strings(input.channels, `${path}.channels`) };
    case 'image.set_channel_visibility':
      return {
        type,
        channel: requiredString(input.channel, `${path}.channel`),
        visible: boolean(input.visible, `${path}.visible`),
      };
    case 'image.isolate_channel':
      return { type, channel: nullableString(input.channel, `${path}.channel`) };
    case 'image.set_contrast':
      return {
        type,
        channel: requiredString(input.channel, `${path}.channel`),
        range: numberTuple(input.range, [2], `${path}.range`) as [number, number],
      };
    case 'image.set_gamma':
      return {
        type,
        channel: requiredString(input.channel, `${path}.channel`),
        gamma: finiteNumber(input.gamma, `${path}.gamma`),
      };
    case 'image.set_viewport':
      return {
        type,
        target:
          input.target === undefined
            ? undefined
            : numberTuple(input.target, [2, 3], `${path}.target`),
        zoom: optionalNumber(input.zoom, `${path}.zoom`),
      };
    case 'cells.set_annotation':
      return { type, annotation: nullableString(input.annotation, `${path}.annotation`) };
    case 'cells.set_category_visibility':
      return {
        type,
        categories: strings(input.categories, `${path}.categories`),
        visible: boolean(input.visible, `${path}.visible`),
      };
    case 'cells.set_style': {
      const renderAs = optionalString(input.renderAs, `${path}.renderAs`);
      if (renderAs !== undefined && renderAs !== 'solid' && renderAs !== 'outline') {
        throw new ChatProtocolError(
          `Unsupported cell render style "${renderAs}"`,
          `${path}.renderAs`,
        );
      }
      const resolution = optionalString(input.resolution, `${path}.resolution`);
      if (
        resolution !== undefined &&
        resolution !== 'auto' &&
        resolution !== 'low' &&
        resolution !== 'medium' &&
        resolution !== 'high'
      ) {
        throw new ChatProtocolError(
          `Unsupported cell resolution "${resolution}"`,
          `${path}.resolution`,
        );
      }
      return {
        type,
        opacity: optionalNumber(input.opacity, `${path}.opacity`),
        lineWidth: optionalNumber(input.lineWidth, `${path}.lineWidth`),
        renderAs,
        resolution,
      };
    }
    case 'transcripts.configure': {
      const viewType = optionalString(input.viewType, `${path}.viewType`);
      if (
        viewType !== undefined &&
        viewType !== 'points' &&
        viewType !== 'heatmap' &&
        viewType !== 'paired' &&
        viewType !== 'counts' &&
        viewType !== 'scores'
      ) {
        throw new ChatProtocolError(
          `Unsupported transcript view type "${viewType}"`,
          `${path}.viewType`,
        );
      }
      return {
        type,
        genes: stringArray(input.genes, `${path}.genes`),
        viewType,
        focusedGene: optionalNullableString(input.focusedGene, `${path}.focusedGene`),
        pairedGenes:
          input.pairedGenes === undefined
            ? undefined
            : stringPair(input.pairedGenes, `${path}.pairedGenes`),
        weights:
          input.weights === undefined ? undefined : numberRecord(input.weights, `${path}.weights`),
        zScore: input.zScore === undefined ? undefined : boolean(input.zScore, `${path}.zScore`),
        pointSize: optionalNumber(input.pointSize, `${path}.pointSize`),
        maxPoints: optionalNumber(input.maxPoints, `${path}.maxPoints`),
        qScore: optionalNumber(input.qScore, `${path}.qScore`),
        heatmapOpacity: optionalNumber(input.heatmapOpacity, `${path}.heatmapOpacity`),
        gridSize: optionalNumber(input.gridSize, `${path}.gridSize`),
        blendedUpperBound: optionalNumber(input.blendedUpperBound, `${path}.blendedUpperBound`),
        calculateScore:
          input.calculateScore === undefined
            ? undefined
            : boolean(input.calculateScore, `${path}.calculateScore`),
      };
    }
    case 'transcripts.calculate_score':
      return { type };
  }
}

function viewerAction(value: unknown): ViewerAction {
  const input = record(value, '$.action');

  // The backend uses snake_case with `type` + `payload`; the viewer adapter uses
  // camelCase with a discriminated `action`. Normalize at this boundary.
  const nestedAction =
    input.action === undefined ? undefined : record(input.action, '$.action.action');
  const payload = nestedAction ?? record(input.payload, '$.action.payload');
  const payloadPath = nestedAction ? '$.action.action' : '$.action.payload';
  const type = viewerActionType(
    nestedAction?.type ?? input.type,
    nestedAction ? '$.action.action.type' : '$.action.type',
  );
  const datasetUuidValue = input.datasetUuid ?? input.dataset_uuid;
  const requiresConfirmation = boolean(
    input.requiresConfirmation ?? input.requires_confirmation,
    '$.action.requires_confirmation',
  );
  if (!requiresConfirmation) {
    throw new ChatProtocolError(
      'Viewer actions must require explicit confirmation',
      '$.action.requires_confirmation',
    );
  }

  return {
    actionId: requiredString(input.actionId ?? input.action_id, '$.action.action_id'),
    datasetUuid:
      datasetUuidValue === undefined
        ? null
        : nullableString(datasetUuidValue, '$.action.dataset_uuid'),
    baseRevision: integer(input.baseRevision ?? input.base_revision, '$.action.base_revision'),
    reason: requiredString(input.reason, '$.action.reason'),
    requiresConfirmation,
    action: viewerCommand(type, payload, payloadPath),
  };
}

export function parseChatStreamEvent(value: unknown): ChatStreamEvent {
  const input = record(value, '$');
  const type = requiredString(input.type, '$.type');
  const base = envelope(input);

  switch (type) {
    case 'run.started':
      return { ...base, type };
    case 'assistant.delta':
      return { ...base, type, delta: requiredString(input.delta, '$.delta') };
    case 'tool.started':
      return { ...base, type, tool: toolDetail(input.tool) };
    case 'tool.completed':
      return { ...base, type, tool: toolDetail(input.tool) };
    case 'citation':
      return { ...base, type, citation: citation(input.citation) };
    case 'artifact.ready':
      return { ...base, type, artifact: artifact(input.artifact) };
    case 'viewer.action.proposed':
      return { ...base, type, action: viewerAction(input.action) };
    case 'assistant.completed': {
      const finishReason = requiredString(input.finish_reason, '$.finish_reason');
      if (finishReason !== 'stop' && finishReason !== 'cancelled' && finishReason !== 'error') {
        throw new ChatProtocolError(
          `Unsupported finish reason "${finishReason}"`,
          '$.finish_reason',
        );
      }
      return {
        ...base,
        type,
        content: typeof input.content === 'string' ? input.content : '',
        finish_reason: finishReason,
      };
    }
    case 'error': {
      const detail = record(input.error, '$.error');
      return {
        ...base,
        type,
        error: {
          code: requiredString(detail.code, '$.error.code'),
          message: requiredString(detail.message, '$.error.message'),
          retryable: boolean(detail.retryable, '$.error.retryable'),
        },
      };
    }
    default:
      throw new ChatProtocolError(`Unsupported event type "${type}"`, '$.type');
  }
}

export function parseChatSession(value: unknown): ChatSession {
  const input = record(value, '$');
  return {
    conversation_id: requiredString(input.conversation_id, '$.conversation_id'),
    expires_at: requiredString(input.expires_at, '$.expires_at'),
  };
}

export interface ViewerActionStaleness {
  stale: boolean;
  reason?: string;
}

export function getViewerActionStaleness(
  action: ViewerAction,
  context: ChatContextSnapshot,
): ViewerActionStaleness {
  if (action.datasetUuid && action.datasetUuid !== context.dataset?.uuid) {
    return { stale: true, reason: 'The action was proposed for a different dataset.' };
  }
  if (action.baseRevision !== context.revision) {
    return { stale: true, reason: 'The viewer changed after this action was proposed.' };
  }
  return { stale: false };
}
