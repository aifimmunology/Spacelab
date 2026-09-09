import type { CapabilityQuery, ViewerAction, ViewerActionEnvelope, ViewerLayerName } from './types';

const MAX_ID_LENGTH = 128;
const MAX_REASON_LENGTH = 2_000;
const MAX_NAME_LENGTH = 256;
const MAX_ACTION_ITEMS = 100;
const ACTION_TYPES = new Set<ViewerAction['type']>([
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
]);

export class ViewerInvariantError extends Error {
  readonly code: string;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(code: string, message: string, details?: Readonly<Record<string, unknown>>) {
    super(message);
    this.name = 'ViewerInvariantError';
    this.code = code;
    this.details = details;
  }
}

const fail = (
  code: string,
  message: string,
  details?: Readonly<Record<string, unknown>>,
): never => {
  throw new ViewerInvariantError(code, message, details);
};

export const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function requirePlainObject(
  value: unknown,
  message: string,
): asserts value is Record<string, unknown> {
  if (!isPlainObject(value)) fail('invalid_action', message);
}

const requireString = (value: unknown, field: string, allowEmpty = false): string => {
  if (typeof value !== 'string' || (!allowEmpty && value.trim().length === 0)) {
    return fail('invalid_action', `${field} must be a non-empty string.`);
  }
  if (value.length > MAX_NAME_LENGTH) {
    return fail('invalid_action', `${field} exceeds ${MAX_NAME_LENGTH} characters.`);
  }
  return value;
};

const requireFinite = (value: unknown, field: string, min = -Infinity, max = Infinity): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    return fail('invalid_action', `${field} must be a finite number between ${min} and ${max}.`);
  }
  return value;
};

const requireStringList = (value: unknown, field: string, max = MAX_ACTION_ITEMS): string[] => {
  if (!Array.isArray(value) || value.length > max) {
    return fail('invalid_action', `${field} must be an array of at most ${max} names.`);
  }
  const names = value.map((item, index) => requireString(item, `${field}[${index}]`));
  if (new Set(names).size !== names.length) {
    return fail('invalid_action', `${field} cannot contain duplicates.`);
  }
  return names;
};

const requireOnlyKeys = (value: Record<string, unknown>, allowed: readonly string[]): void => {
  const unexpected = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unexpected.length > 0) {
    fail('invalid_action', `Unexpected action field(s): ${unexpected.join(', ')}.`);
  }
};

const requireNamedPositiveNumberMap = (value: unknown, field: string): void => {
  requirePlainObject(value, `${field} must be an object.`);
  if (Object.keys(value).length > MAX_ACTION_ITEMS) {
    fail('invalid_action', `${field} must be an object with at most ${MAX_ACTION_ITEMS} entries.`);
  }
  Object.entries(value).forEach(([name, weight]) => {
    requireString(name, `${field} key`);
    const finiteWeight = requireFinite(weight, `${field}.${name}`, 0, 1_000_000);
    if (finiteWeight <= 0) {
      fail('invalid_action', `${field}.${name} must be greater than zero.`);
    }
  });
};

export function assertViewerAction(action: unknown): asserts action is ViewerAction {
  requirePlainObject(action, 'action must be an object.');
  if (typeof action.type !== 'string' || !ACTION_TYPES.has(action.type as ViewerAction['type'])) {
    fail('invalid_action', 'action.type is not supported.');
  }

  switch (action.type) {
    case 'dataset.select':
      requireOnlyKeys(action, ['type', 'datasetUuid']);
      requireString(action.datasetUuid, 'action.datasetUuid');
      return;
    case 'gallery.set_filters': {
      requireOnlyKeys(action, ['type', 'filters', 'mode']);
      requirePlainObject(action.filters, 'action.filters must be an object.');
      if (Object.keys(action.filters).length > MAX_ACTION_ITEMS) {
        fail('invalid_action', `action.filters must have at most ${MAX_ACTION_ITEMS} entries.`);
      }
      Object.entries(action.filters).forEach(([key, value]) => {
        requireString(key, 'filter key');
        requireString(value, `action.filters.${key}`);
      });
      if (action.mode !== undefined && action.mode !== 'replace' && action.mode !== 'merge') {
        fail('invalid_action', 'action.mode must be replace or merge.');
      }
      return;
    }
    case 'layers.set_visibility': {
      requireOnlyKeys(action, ['type', 'visibility']);
      requirePlainObject(action.visibility, 'action.visibility must be an object.');
      const layerNames: ViewerLayerName[] = ['tissue', 'cells', 'transcripts'];
      if (Object.keys(action.visibility).length === 0)
        fail('invalid_action', 'At least one layer is required.');
      Object.entries(action.visibility).forEach(([key, visible]) => {
        if (!layerNames.includes(key as ViewerLayerName) || typeof visible !== 'boolean') {
          fail('invalid_action', `Invalid visibility for layer ${key}.`);
        }
      });
      return;
    }
    case 'image.set_channels':
      requireOnlyKeys(action, ['type', 'channels']);
      requireStringList(action.channels, 'action.channels', 16);
      return;
    case 'image.set_channel_visibility':
      requireOnlyKeys(action, ['type', 'channel', 'visible']);
      requireString(action.channel, 'action.channel');
      if (typeof action.visible !== 'boolean')
        fail('invalid_action', 'action.visible must be boolean.');
      return;
    case 'image.isolate_channel':
      requireOnlyKeys(action, ['type', 'channel']);
      if (action.channel !== null) requireString(action.channel, 'action.channel');
      return;
    case 'image.set_contrast':
      requireOnlyKeys(action, ['type', 'channel', 'range']);
      requireString(action.channel, 'action.channel');
      if (!Array.isArray(action.range) || action.range.length !== 2)
        return fail('invalid_action', 'action.range must contain two numbers.');
      requireFinite(action.range[0], 'action.range[0]');
      requireFinite(action.range[1], 'action.range[1]');
      if (action.range[0] > action.range[1])
        fail('invalid_action', 'Contrast lower bound cannot exceed upper bound.');
      return;
    case 'image.set_gamma':
      requireOnlyKeys(action, ['type', 'channel', 'gamma']);
      requireString(action.channel, 'action.channel');
      requireFinite(action.gamma, 'action.gamma', 0.1, 5);
      return;
    case 'image.set_viewport':
      requireOnlyKeys(action, ['type', 'target', 'zoom']);
      if (action.target === undefined && action.zoom === undefined)
        fail('invalid_action', 'A target or zoom is required.');
      if (action.target !== undefined) {
        const target = action.target;
        if (!Array.isArray(target))
          return fail('invalid_action', 'action.target must be an array.');
        if (target.length !== 2 && target.length !== 3) {
          fail('invalid_action', 'action.target must have two or three coordinates.');
        }
        target.forEach((value, index) => {
          requireFinite(value, `action.target[${index}]`);
        });
      }
      if (action.zoom !== undefined) requireFinite(action.zoom, 'action.zoom', -50, 50);
      return;
    case 'cells.set_annotation':
      requireOnlyKeys(action, ['type', 'annotation']);
      if (action.annotation !== null) requireString(action.annotation, 'action.annotation');
      return;
    case 'cells.set_category_visibility':
      requireOnlyKeys(action, ['type', 'categories', 'visible']);
      if (requireStringList(action.categories, 'action.categories').length === 0)
        fail('invalid_action', 'At least one category is required.');
      if (typeof action.visible !== 'boolean')
        fail('invalid_action', 'action.visible must be boolean.');
      return;
    case 'cells.set_style':
      requireOnlyKeys(action, ['type', 'opacity', 'lineWidth', 'renderAs', 'resolution']);
      if (Object.keys(action).length === 1)
        fail('invalid_action', 'At least one cell style field is required.');
      if (action.opacity !== undefined) requireFinite(action.opacity, 'action.opacity', 0, 1);
      if (action.lineWidth !== undefined)
        requireFinite(action.lineWidth, 'action.lineWidth', 0.5, 10);
      if (
        action.renderAs !== undefined &&
        action.renderAs !== 'solid' &&
        action.renderAs !== 'outline'
      )
        fail('invalid_action', 'Invalid renderAs value.');
      if (
        action.resolution !== undefined &&
        !['auto', 'low', 'medium', 'high'].includes(action.resolution as string)
      )
        fail('invalid_action', 'Invalid resolution value.');
      return;
    case 'transcripts.configure': {
      requireOnlyKeys(action, [
        'type',
        'genes',
        'viewType',
        'focusedGene',
        'pairedGenes',
        'weights',
        'zScore',
        'pointSize',
        'maxPoints',
        'qScore',
        'heatmapOpacity',
        'gridSize',
        'blendedUpperBound',
        'calculateScore',
      ]);
      if (Object.keys(action).length === 1)
        fail('invalid_action', 'At least one transcript setting is required.');
      if (action.genes !== undefined) requireStringList(action.genes, 'action.genes');
      if (
        action.viewType !== undefined &&
        !['points', 'heatmap', 'paired', 'counts', 'scores'].includes(action.viewType as string)
      )
        fail('invalid_action', 'Invalid transcript viewType.');
      if (action.focusedGene !== undefined && action.focusedGene !== null)
        requireString(action.focusedGene, 'action.focusedGene');
      if (action.pairedGenes !== undefined) {
        const pair = requireStringList(action.pairedGenes, 'action.pairedGenes', 2);
        if (pair.length !== 2)
          fail('invalid_action', 'action.pairedGenes must contain exactly two genes.');
      }
      if (action.weights !== undefined)
        requireNamedPositiveNumberMap(action.weights, 'action.weights');
      if (action.zScore !== undefined && typeof action.zScore !== 'boolean')
        fail('invalid_action', 'action.zScore must be boolean.');
      if (action.pointSize !== undefined)
        requireFinite(action.pointSize, 'action.pointSize', 0.1, 5);
      if (action.maxPoints !== undefined)
        requireFinite(action.maxPoints, 'action.maxPoints', 10_000, 1_000_000);
      if (action.maxPoints !== undefined && !Number.isSafeInteger(action.maxPoints))
        fail('invalid_action', 'action.maxPoints must be an integer.');
      if (action.qScore !== undefined) requireFinite(action.qScore, 'action.qScore', 0, 100);
      if (action.heatmapOpacity !== undefined)
        requireFinite(action.heatmapOpacity, 'action.heatmapOpacity', 0.1, 1);
      if (action.gridSize !== undefined) requireFinite(action.gridSize, 'action.gridSize', 10, 100);
      if (action.blendedUpperBound !== undefined)
        requireFinite(action.blendedUpperBound, 'action.blendedUpperBound', 1, 100);
      if (action.calculateScore !== undefined && typeof action.calculateScore !== 'boolean')
        fail('invalid_action', 'action.calculateScore must be boolean.');
      return;
    }
    case 'transcripts.calculate_score':
      requireOnlyKeys(action, ['type']);
  }
}

export function assertViewerActionEnvelope(value: unknown): asserts value is ViewerActionEnvelope {
  if (!isPlainObject(value))
    return fail('invalid_envelope', 'Viewer action envelope must be an object.');
  if (
    typeof value.actionId !== 'string' ||
    value.actionId.length === 0 ||
    value.actionId.length > MAX_ID_LENGTH
  )
    fail('invalid_envelope', 'actionId is invalid.');
  if (value.datasetUuid !== null) requireString(value.datasetUuid, 'datasetUuid');
  if (!Number.isSafeInteger(value.baseRevision) || (value.baseRevision as number) < 0)
    fail('invalid_envelope', 'baseRevision must be a non-negative safe integer.');
  if (typeof value.reason !== 'string' || value.reason.length > MAX_REASON_LENGTH)
    fail('invalid_envelope', `reason must be at most ${MAX_REASON_LENGTH} characters.`);
  if (typeof value.requiresConfirmation !== 'boolean')
    fail('invalid_envelope', 'requiresConfirmation must be boolean.');
  assertViewerAction(value.action);
}

export function assertCapabilityQuery(query: CapabilityQuery): void {
  if (
    !['datasets', 'image_channels', 'cell_annotations', 'cell_categories', 'genes'].includes(
      query.kind,
    )
  )
    fail('invalid_query', 'Unknown capability kind.');
  if (
    query.query !== undefined &&
    (typeof query.query !== 'string' || query.query.length > MAX_NAME_LENGTH)
  )
    fail('invalid_query', 'Capability query is invalid.');
  if (
    query.limit !== undefined &&
    (!Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > 100)
  )
    fail('invalid_query', 'Capability limit must be an integer from 1 to 100.');
}

export function resolveUniqueName(
  requested: string,
  available: readonly string[],
  kind: string,
): string {
  const exact = available.filter((name) => name === requested);
  if (exact.length === 1) return exact[0];
  const folded = requested.toLocaleLowerCase();
  const caseInsensitive = available.filter((name) => name.toLocaleLowerCase() === folded);
  if (caseInsensitive.length === 1) return caseInsensitive[0];
  if (caseInsensitive.length > 1)
    fail('ambiguous_name', `${kind} “${requested}” is ambiguous.`, {
      matches: caseInsensitive.slice(0, 10),
    });
  return fail('unknown_name', `${kind} “${requested}” is not available.`);
}

export function boundedSearch(
  kind: CapabilityQuery['kind'],
  values: readonly string[],
  query?: string,
  requestedLimit = 25,
) {
  const limit = Math.min(100, Math.max(1, requestedLimit));
  const needle = query?.trim().toLocaleLowerCase() ?? '';
  const matches: string[] = [];
  let total = 0;
  for (const value of values) {
    if (needle && !value.toLocaleLowerCase().includes(needle)) continue;
    total += 1;
    if (matches.length < limit) matches.push(value);
  }
  return { kind, total, matches, truncated: total > matches.length };
}
