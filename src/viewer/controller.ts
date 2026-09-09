import {
  assertCapabilityQuery,
  assertViewerActionEnvelope,
  ViewerInvariantError,
} from './invariants';
import type {
  CapabilityQuery,
  CapabilitySearchResult,
  ViewerAction,
  ViewerActionEnvelope,
  ViewerActionError,
  ViewerActionResult,
  ViewerAdapterBindings,
  ViewerBindingSlice,
  ViewerSliceAdapter,
  ViewerSnapshot,
  ViewerUndoResult,
} from './types';
import { VIEWER_ACTION_SCHEMA_VERSION } from './types';

type AnySliceAdapter = ViewerSliceAdapter<unknown>;

interface HistoryEntry {
  actionId: string;
  datasetUuid: string | null;
  slice: BindingSlice;
  undo: () => void | Promise<void>;
}

interface ActiveOperation {
  generation: number;
  invalidated: boolean;
}

interface RetryableFailure {
  /** Guards against reusing an action ID with a different payload. */
  envelopeKey: string;
  /** A retry is valid only while no later viewer change has occurred. */
  retryRevision: number;
}

type BindingSlice = ViewerBindingSlice;

type BindingRevisionKeys = Readonly<Record<BindingSlice, string | null>>;

const BINDING_SLICES: readonly BindingSlice[] = [
  'dataset',
  'gallery',
  'layers',
  'image',
  'cells',
  'transcripts',
];

const MAX_HISTORY = 20;
const MAX_RESULT_CACHE = 100;
const RETRYABLE_INVARIANT_CODES = new Set([
  'dataset_not_ready',
  'image_not_ready',
  'viewport_not_ready',
  'cells_not_ready',
  'transcripts_not_ready',
  'score_in_progress',
  'annotation_load_failed',
]);

const isRetryableInvariant = (error: unknown): error is ViewerInvariantError =>
  error instanceof ViewerInvariantError && RETRYABLE_INVARIANT_CODES.has(error.code);

const asActionError = (error: unknown): ViewerActionError => {
  if (error instanceof ViewerInvariantError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    };
  }
  return {
    code: 'action_failed',
    message: error instanceof Error ? error.message : 'The viewer action failed.',
  };
};

const routeAction = (
  bindings: ViewerAdapterBindings,
  action: ViewerAction,
): AnySliceAdapter | undefined => {
  if (action.type === 'dataset.select' || action.type.startsWith('gallery.'))
    return bindings.gallery;
  if (action.type.startsWith('layers.')) return bindings.layers;
  if (action.type.startsWith('image.')) return bindings.image;
  if (action.type.startsWith('cells.')) return bindings.cells;
  if (action.type.startsWith('transcripts.')) return bindings.transcripts;
  return undefined;
};

const revisionKeysFor = (bindings: ViewerAdapterBindings): BindingRevisionKeys => ({
  dataset: bindings.datasetUuid,
  gallery: bindings.gallery?.revisionKey ?? null,
  layers: bindings.layers?.revisionKey ?? null,
  image: bindings.image?.revisionKey ?? null,
  cells: bindings.cells?.revisionKey ?? null,
  transcripts: bindings.transcripts?.revisionKey ?? null,
});

const commitSliceFor = (action: ViewerAction): BindingSlice => {
  if (action.type === 'dataset.select') return 'dataset';
  if (action.type.startsWith('gallery.')) return 'gallery';
  if (action.type.startsWith('layers.')) return 'layers';
  if (action.type.startsWith('image.')) return 'image';
  if (action.type.startsWith('cells.')) return 'cells';
  return 'transcripts';
};

export class ViewerActionController {
  private bindings: ViewerAdapterBindings;
  private revision = 0;
  private lastRevisionKeys: BindingRevisionKeys;
  /**
   * Baseline keys for state slices an in-flight controller operation owns.
   * A commit settles only when its own slice publishes a different key.
   */
  private readonly pendingCommits = new Map<BindingSlice, string | null>();
  private operationGeneration = 0;
  private activeOperation: ActiveOperation | null = null;
  private busy = false;
  private readonly history: HistoryEntry[] = [];
  private readonly resultCache = new Map<string, ViewerActionResult>();
  private readonly retryableFailures = new Map<string, RetryableFailure>();
  private readonly onChange: () => void;

  constructor(bindings: ViewerAdapterBindings, onChange: () => void = () => undefined) {
    this.bindings = bindings;
    this.lastRevisionKeys = revisionKeysFor(bindings);
    this.onChange = onChange;
  }

  /** Called after React commits to publish adapters and observe direct UI changes. */
  updateBindings(bindings: ViewerAdapterBindings): void {
    this.bindings = bindings;
    const nextKeys = revisionKeysFor(bindings);
    const changedSlices = BINDING_SLICES.filter(
      (slice) => nextKeys[slice] !== this.lastRevisionKeys[slice],
    );
    if (changedSlices.length === 0) return;

    let hasExternalChange = false;
    for (const slice of changedSlices) {
      if (this.pendingCommits.has(slice) && nextKeys[slice] !== this.pendingCommits.get(slice)) {
        this.pendingCommits.delete(slice);
      } else {
        hasExternalChange = true;
      }
    }

    if (hasExternalChange) {
      if (this.activeOperation) this.activeOperation.invalidated = true;
      this.revision += 1;
      this.history.length = 0;
      this.retryableFailures.clear();
    }
    this.lastRevisionKeys = nextKeys;
  }

  dispose(): void {
    if (this.activeOperation) this.activeOperation.invalidated = true;
    this.activeOperation = null;
    this.pendingCommits.clear();
    this.retryableFailures.clear();
  }

  private beginOperation(): ActiveOperation {
    const operation = {
      generation: ++this.operationGeneration,
      invalidated: false,
    };
    this.activeOperation = operation;
    return operation;
  }

  private endOperation(operation: ActiveOperation): void {
    if (this.activeOperation?.generation === operation.generation) {
      this.activeOperation = null;
    }
  }

  getRevision(): number {
    return this.revision;
  }

  getCanUndo(): boolean {
    return this.history.length > 0;
  }

  private canUndoAction(actionId: string): boolean {
    return this.history.at(-1)?.actionId === actionId;
  }

  getSnapshot(): ViewerSnapshot {
    const { datasetUuid, gallery, layers, image, cells, transcripts } = this.bindings;
    return {
      schemaVersion: VIEWER_ACTION_SCHEMA_VERSION,
      revision: this.revision,
      datasetUuid,
      screen: datasetUuid ? 'dataset' : 'gallery',
      ...(gallery ? { gallery: gallery.snapshot } : {}),
      ...(layers ? { layers: layers.snapshot } : {}),
      ...(image ? { image: image.snapshot } : {}),
      ...(cells ? { cells: cells.snapshot } : {}),
      ...(transcripts ? { transcripts: transcripts.snapshot } : {}),
    };
  }

  private remember(result: ViewerActionResult): ViewerActionResult {
    this.retryableFailures.delete(result.actionId);
    this.resultCache.set(result.actionId, result);
    if (this.resultCache.size > MAX_RESULT_CACHE) {
      const oldest = this.resultCache.keys().next().value;
      if (oldest !== undefined) this.resultCache.delete(oldest);
    }
    return result;
  }

  private rememberRetryableFailure(envelope: ViewerActionEnvelope, envelopeKey: string): void {
    this.retryableFailures.set(envelope.actionId, {
      envelopeKey,
      retryRevision: this.revision,
    });
    if (this.retryableFailures.size > MAX_RESULT_CACHE) {
      const oldest = this.retryableFailures.keys().next().value;
      if (oldest !== undefined) this.retryableFailures.delete(oldest);
    }
  }

  private result(
    envelope: Pick<ViewerActionEnvelope, 'actionId'>,
    status: ViewerActionResult['status'],
    previousRevision: number,
    error?: ViewerActionError,
    undoAvailable = false,
  ): ViewerActionResult {
    return {
      actionId: envelope.actionId,
      status,
      previousRevision,
      revision: this.revision,
      undoAvailable,
      ...(error ? { error } : {}),
    };
  }

  async dispatch(
    value: unknown,
    options: { confirmed?: boolean } = {},
  ): Promise<ViewerActionResult> {
    let envelope: ViewerActionEnvelope;
    try {
      assertViewerActionEnvelope(value);
      envelope = value;
    } catch (error) {
      const actionId =
        value !== null &&
        typeof value === 'object' &&
        'actionId' in value &&
        typeof value.actionId === 'string'
          ? value.actionId
          : 'invalid';
      return this.result({ actionId }, 'rejected', this.revision, asActionError(error));
    }

    const envelopeKey = JSON.stringify(envelope);
    const retryableFailure = this.retryableFailures.get(envelope.actionId);
    if (retryableFailure && retryableFailure.envelopeKey !== envelopeKey) {
      return this.result(envelope, 'rejected', this.revision, {
        code: 'action_id_reused',
        message: 'This action ID was already used for a different viewer action.',
      });
    }
    const isRetry = retryableFailure?.retryRevision === this.revision;
    if (retryableFailure && !isRetry) this.retryableFailures.delete(envelope.actionId);

    const cached = this.resultCache.get(envelope.actionId);
    if (cached) {
      return {
        ...cached,
        revision: this.revision,
        undoAvailable: cached.status === 'applied' && this.canUndoAction(envelope.actionId),
      };
    }
    const previousRevision = this.revision;

    if (this.busy || this.pendingCommits.size > 0) {
      return this.result(envelope, 'busy', previousRevision, {
        code: 'viewer_busy',
        message: 'The viewer is still applying the previous action.',
      });
    }
    if (envelope.requiresConfirmation && options.confirmed !== true) {
      return this.result(envelope, 'confirmation_required', previousRevision, {
        code: 'confirmation_required',
        message: 'This proposed viewer action must be confirmed before dispatch.',
      });
    }
    if (!isRetry && envelope.baseRevision !== this.revision) {
      return this.result(envelope, 'stale', previousRevision, {
        code: 'stale_revision',
        message: `Action was based on revision ${envelope.baseRevision}; the viewer is at revision ${this.revision}.`,
      });
    }
    if (envelope.datasetUuid !== this.bindings.datasetUuid) {
      return this.result(envelope, 'stale', previousRevision, {
        code: 'dataset_changed',
        message: 'The active dataset changed after this action was proposed.',
      });
    }
    if (envelope.action.type === 'gallery.set_filters' && this.bindings.datasetUuid !== null) {
      return this.result(envelope, 'rejected', previousRevision, {
        code: 'wrong_screen',
        message: 'Gallery filters can only be changed from the tissue gallery.',
      });
    }
    if (
      envelope.action.type === 'dataset.select' &&
      envelope.action.datasetUuid === this.bindings.datasetUuid
    ) {
      return this.remember(this.result(envelope, 'noop', previousRevision));
    }

    const target = routeAction(this.bindings, envelope.action);
    if (!target?.accepts(envelope.action)) {
      return this.result(envelope, 'rejected', previousRevision, {
        code: 'unsupported_action',
        message: `The active viewer cannot apply ${envelope.action.type}.`,
      });
    }

    try {
      if (!target.wouldChange(envelope.action)) {
        return this.remember(this.result(envelope, 'noop', previousRevision));
      }
    } catch (error) {
      const retryable = !(error instanceof ViewerInvariantError) || isRetryableInvariant(error);
      const result = this.result(
        envelope,
        retryable ? 'failed' : 'rejected',
        previousRevision,
        asActionError(error),
      );
      if (retryable) this.rememberRetryableFailure(envelope, envelopeKey);
      else this.remember(result);
      return result;
    }

    this.busy = true;
    this.retryableFailures.delete(envelope.actionId);
    const operation = this.beginOperation();
    const commitSlices = target.affectedSlices?.(envelope.action) ?? [
      commitSliceFor(envelope.action),
    ];
    const commitSlice = commitSlices[0];
    for (const slice of commitSlices) {
      this.pendingCommits.set(slice, this.lastRevisionKeys[slice]);
    }
    this.revision += 1;
    this.onChange();
    try {
      const outcome = await target.apply(envelope.action);
      if (
        envelope.action.type !== 'dataset.select' &&
        this.bindings.datasetUuid !== envelope.datasetUuid
      ) {
        this.pendingCommits.clear();
        this.history.length = 0;
        const result = this.remember(
          this.result(envelope, 'stale', previousRevision, {
            code: 'dataset_changed',
            message: 'The active dataset changed while this action was being applied.',
          }),
        );
        this.onChange();
        return result;
      }
      if (operation.invalidated) {
        this.pendingCommits.clear();
        this.history.length = 0;
        const result = this.remember(
          this.result(envelope, 'stale', previousRevision, {
            code: 'stale_revision',
            message: 'Viewer state changed while this action was being applied.',
          }),
        );
        this.onChange();
        return result;
      }
      if (outcome.undo) {
        this.history.push({
          actionId: envelope.actionId,
          datasetUuid:
            envelope.action.type === 'dataset.select'
              ? envelope.action.datasetUuid
              : envelope.datasetUuid,
          slice: commitSlice,
          undo: outcome.undo,
        });
        if (this.history.length > MAX_HISTORY) this.history.shift();
      } else if (outcome.changed) {
        // Once a later change cannot itself be reversed, older closures are no
        // longer safe to expose as though they undo that latest action.
        this.history.length = 0;
      }
      if (!outcome.changed) {
        for (const slice of commitSlices) this.pendingCommits.delete(slice);
      }
      const result = this.remember(
        this.result(
          envelope,
          outcome.changed ? 'applied' : 'noop',
          previousRevision,
          undefined,
          outcome.changed && this.canUndoAction(envelope.actionId),
        ),
      );
      this.onChange();
      return result;
    } catch (error) {
      this.pendingCommits.clear();
      if (operation.invalidated) {
        this.history.length = 0;
        const result = this.remember(
          this.result(envelope, 'stale', previousRevision, {
            code: 'stale_revision',
            message: 'Viewer state changed while this action was being applied.',
          }),
        );
        this.onChange();
        return result;
      }
      const status =
        error instanceof ViewerInvariantError && !isRetryableInvariant(error)
          ? 'rejected'
          : 'failed';
      const result = this.result(envelope, status, previousRevision, asActionError(error));
      if (status === 'rejected') this.remember(result);
      else this.rememberRetryableFailure(envelope, envelopeKey);
      this.onChange();
      return result;
    } finally {
      this.endOperation(operation);
      this.busy = false;
    }
  }

  async undo(
    expectedRevision = this.revision,
    expectedActionId?: string,
  ): Promise<ViewerUndoResult> {
    const previousRevision = this.revision;
    const finish = (
      status: ViewerUndoResult['status'],
      entry?: HistoryEntry,
      error?: ViewerActionError,
    ): ViewerUndoResult => ({
      status,
      previousRevision,
      revision: this.revision,
      undoAvailable: expectedActionId ? this.canUndoAction(expectedActionId) : this.getCanUndo(),
      ...(entry ? { actionId: entry.actionId } : {}),
      ...(error ? { error } : {}),
    });

    if (this.busy || this.pendingCommits.size > 0) {
      return finish('busy', undefined, {
        code: 'viewer_busy',
        message: 'The viewer is still applying an action.',
      });
    }
    if (expectedRevision !== this.revision) {
      return finish('stale', undefined, {
        code: 'stale_revision',
        message: `Undo expected revision ${expectedRevision}; the viewer is at revision ${this.revision}.`,
      });
    }
    const entry = this.history.at(-1);
    if (
      !entry ||
      entry.datasetUuid !== this.bindings.datasetUuid ||
      (expectedActionId !== undefined && entry.actionId !== expectedActionId)
    ) {
      return finish('unavailable');
    }

    this.busy = true;
    const operation = this.beginOperation();
    this.pendingCommits.set(entry.slice, this.lastRevisionKeys[entry.slice]);
    this.revision += 1;
    this.onChange();
    try {
      await entry.undo();
      if (operation.invalidated) {
        this.pendingCommits.clear();
        this.history.length = 0;
        this.onChange();
        return finish('stale', entry, {
          code: 'stale_revision',
          message: 'Viewer state changed while the action was being undone.',
        });
      }
      this.history.pop();
      this.onChange();
      return finish('applied', entry);
    } catch (error) {
      this.pendingCommits.clear();
      this.onChange();
      return finish('failed', entry, asActionError(error));
    } finally {
      this.endOperation(operation);
      this.busy = false;
    }
  }

  searchCapabilities(query: CapabilityQuery): CapabilitySearchResult {
    assertCapabilityQuery(query);
    const adapters = [
      this.bindings.gallery,
      this.bindings.image,
      this.bindings.cells,
      this.bindings.transcripts,
    ];
    for (const adapter of adapters) {
      const result = adapter?.searchCapabilities?.(query);
      if (result) return result;
    }
    return { kind: query.kind, total: 0, matches: [], truncated: false };
  }
}
