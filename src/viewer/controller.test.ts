import { describe, expect, it, vi } from 'vitest';

import { ViewerActionController } from './controller';
import type {
  GalleryViewerSnapshot,
  LayersViewerSnapshot,
  ViewerAction,
  ViewerActionEnvelope,
  ViewerApplyOutcome,
  ViewerAdapterBindings,
  ViewerSliceAdapter,
} from './types';

const envelope = (
  action: ViewerAction,
  overrides: Partial<ViewerActionEnvelope> = {},
): ViewerActionEnvelope => ({
  actionId: 'action-1',
  datasetUuid: 'dataset-1',
  baseRevision: 0,
  reason: 'Requested in chat',
  requiresConfirmation: false,
  action,
  ...overrides,
});

const visibilityAction = (visible: boolean): ViewerAction => ({
  type: 'layers.set_visibility',
  visibility: { cells: visible },
});

const galleryBinding = (
  revisionKey = 'filters-changed',
): ViewerSliceAdapter<GalleryViewerSnapshot> => ({
  snapshot: {
    status: 'ready',
    datasetCount: 1,
    visibleDatasetCount: 1,
    datasets: [{ uuid: 'dataset-1', label: 'Dataset 1' }],
    datasetsTruncated: false,
    activeFilters: { species: 'mouse' },
    filterOptions: { species: ['mouse'] },
    filterOptionsTruncated: false,
  },
  revisionKey,
  accepts: () => false,
  wouldChange: () => false,
  apply: () => ({ changed: false }),
});

const layerHarness = () => {
  let visible = true;
  let applyCount = 0;

  const bindings = (): ViewerAdapterBindings => {
    const snapshot: LayersViewerSnapshot = {
      visibility: { tissue: true, cells: visible, transcripts: true },
    };
    const adapter: ViewerSliceAdapter<LayersViewerSnapshot> = {
      snapshot,
      revisionKey: String(visible),
      accepts: (action) => action.type === 'layers.set_visibility',
      wouldChange: (action) =>
        action.type === 'layers.set_visibility' &&
        action.visibility.cells !== undefined &&
        action.visibility.cells !== visible,
      apply: (action) => {
        if (action.type !== 'layers.set_visibility' || action.visibility.cells === undefined) {
          return { changed: false };
        }
        const before = visible;
        visible = action.visibility.cells;
        applyCount += 1;
        return {
          changed: true,
          undo: () => {
            visible = before;
          },
        };
      },
    };
    return { datasetUuid: 'dataset-1', layers: adapter };
  };

  return {
    bindings,
    get visible() {
      return visible;
    },
    set visible(value: boolean) {
      visible = value;
    },
    get applyCount() {
      return applyCount;
    },
  };
};

describe('ViewerActionController', () => {
  it('applies a current action and undoes it with monotonic revisions', async () => {
    const harness = layerHarness();
    const controller = new ViewerActionController(harness.bindings());

    const result = await controller.dispatch(envelope(visibilityAction(false)));
    expect(result).toMatchObject({ status: 'applied', previousRevision: 0, revision: 1 });
    expect(harness.visible).toBe(false);

    controller.updateBindings(harness.bindings());
    expect(controller.getCanUndo()).toBe(true);
    const undo = await controller.undo(1);
    expect(undo).toMatchObject({ status: 'applied', previousRevision: 1, revision: 2 });
    expect(harness.visible).toBe(true);
    controller.updateBindings(harness.bindings());
    expect(controller.getCanUndo()).toBe(false);
  });

  it('scopes undo to the action receipt and clears older history after a non-undoable change', async () => {
    let visible = true;
    const bindings = (): ViewerAdapterBindings => ({
      datasetUuid: 'dataset-1',
      layers: {
        snapshot: { visibility: { tissue: true, cells: visible, transcripts: true } },
        revisionKey: String(visible),
        accepts: (action) => action.type === 'layers.set_visibility',
        wouldChange: (action) =>
          action.type === 'layers.set_visibility' && action.visibility.cells !== visible,
        apply: (action) => {
          if (action.type !== 'layers.set_visibility' || action.visibility.cells === undefined) {
            return { changed: false };
          }
          const before = visible;
          visible = action.visibility.cells;
          return action.visibility.cells
            ? { changed: true }
            : {
                changed: true,
                undo: () => {
                  visible = before;
                },
              };
        },
      },
    });
    const controller = new ViewerActionController(bindings());

    const first = await controller.dispatch(envelope(visibilityAction(false)));
    expect(first).toMatchObject({ status: 'applied', undoAvailable: true });
    controller.updateBindings(bindings());

    const second = await controller.dispatch(
      envelope(visibilityAction(true), { actionId: 'action-2', baseRevision: 1 }),
    );
    expect(second).toMatchObject({ status: 'applied', revision: 2, undoAvailable: false });
    controller.updateBindings(bindings());

    await expect(controller.undo(2, 'action-2')).resolves.toMatchObject({
      status: 'unavailable',
      undoAvailable: false,
    });
    await expect(controller.undo(2, 'action-1')).resolves.toMatchObject({
      status: 'unavailable',
      undoAvailable: false,
    });
    expect(visible).toBe(true);
  });

  it('allows one exact retry after a transient apply failure without reusing action IDs', async () => {
    let visible = true;
    let attempts = 0;
    const bindings = (): ViewerAdapterBindings => ({
      datasetUuid: 'dataset-1',
      layers: {
        snapshot: { visibility: { tissue: true, cells: visible, transcripts: true } },
        revisionKey: String(visible),
        accepts: (action) => action.type === 'layers.set_visibility',
        wouldChange: () => true,
        apply: (action) => {
          attempts += 1;
          if (attempts === 1) throw new Error('temporary loader failure');
          if (action.type !== 'layers.set_visibility' || action.visibility.cells === undefined) {
            return { changed: false };
          }
          visible = action.visibility.cells;
          return { changed: true };
        },
      },
    });
    const controller = new ViewerActionController(bindings());
    const proposed = envelope(visibilityAction(false));

    await expect(controller.dispatch(proposed)).resolves.toMatchObject({
      status: 'failed',
      revision: 1,
      undoAvailable: false,
    });
    await expect(
      controller.dispatch({ ...proposed, action: visibilityAction(true) }),
    ).resolves.toMatchObject({
      status: 'rejected',
      error: { code: 'action_id_reused' },
    });
    await expect(controller.dispatch(proposed)).resolves.toMatchObject({
      status: 'applied',
      previousRevision: 1,
      revision: 2,
      undoAvailable: false,
    });
    expect(attempts).toBe(2);
    expect(visible).toBe(false);
  });

  it('rejects stale revisions and dataset contexts without applying', async () => {
    const harness = layerHarness();
    const controller = new ViewerActionController(harness.bindings());

    const stale = await controller.dispatch(envelope(visibilityAction(false), { baseRevision: 4 }));
    const wrongDataset = await controller.dispatch(
      envelope(visibilityAction(false), { actionId: 'action-2', datasetUuid: 'dataset-2' }),
    );

    expect(stale.status).toBe('stale');
    expect(stale.error?.code).toBe('stale_revision');
    expect(wrongDataset.status).toBe('stale');
    expect(wrongDataset.error?.code).toBe('dataset_changed');
    expect(harness.applyCount).toBe(0);
  });

  it('requires explicit confirmation and treats successful action IDs idempotently', async () => {
    const harness = layerHarness();
    const controller = new ViewerActionController(harness.bindings());
    const proposed = envelope(visibilityAction(false), { requiresConfirmation: true });

    expect((await controller.dispatch(proposed)).status).toBe('confirmation_required');
    const applied = await controller.dispatch(proposed, { confirmed: true });
    const replayed = await controller.dispatch(proposed, { confirmed: true });

    expect(applied.status).toBe('applied');
    expect(replayed).toEqual(applied);
    expect(harness.applyCount).toBe(1);
  });

  it('advances revision and clears undo when live UI state changes outside dispatch', async () => {
    const harness = layerHarness();
    const controller = new ViewerActionController(harness.bindings());
    await controller.dispatch(envelope(visibilityAction(false)));
    controller.updateBindings(harness.bindings());
    expect(controller.getCanUndo()).toBe(true);

    harness.visible = true;
    controller.updateBindings(harness.bindings());

    expect(controller.getRevision()).toBe(2);
    expect(controller.getCanUndo()).toBe(false);
  });

  it('observes owner-rendered bindings without scheduling a duplicate React render', () => {
    const notify = vi.fn();
    const controller = new ViewerActionController(
      { datasetUuid: 'dataset-1', gallery: galleryBinding('initial') },
      notify,
    );

    controller.updateBindings({ datasetUuid: 'dataset-1', gallery: galleryBinding('panned') });

    expect(controller.getRevision()).toBe(1);
    expect(controller.getSnapshot().gallery?.status).toBe('ready');
    expect(notify).not.toHaveBeenCalled();
  });

  it('keeps an action pending for its own slice while unrelated commits advance revision', async () => {
    const harness = layerHarness();
    const controller = new ViewerActionController(harness.bindings());

    await controller.dispatch(envelope(visibilityAction(false)));
    controller.updateBindings(harness.bindings());
    expect(controller.getCanUndo()).toBe(true);

    const staleLayerBinding = harness.bindings().layers;
    await controller.dispatch(
      envelope(visibilityAction(true), { actionId: 'action-2', baseRevision: 1 }),
    );

    const gallery = galleryBinding();
    controller.updateBindings({
      datasetUuid: 'dataset-1',
      layers: staleLayerBinding,
      gallery,
    });

    expect(controller.getRevision()).toBe(3);
    expect(controller.getCanUndo()).toBe(false);
    expect(
      (
        await controller.dispatch(
          envelope(visibilityAction(false), { actionId: 'action-3', baseRevision: 3 }),
        )
      ).status,
    ).toBe('busy');

    controller.updateBindings({ ...harness.bindings(), gallery });
    expect(controller.getRevision()).toBe(3);
    await expect(
      controller.dispatch(
        envelope(visibilityAction(false), { actionId: 'action-3', baseRevision: 3 }),
      ),
    ).resolves.toMatchObject({ status: 'applied', previousRevision: 3, revision: 4 });
  });

  it('invalidates an awaited action when an unrelated slice commits', async () => {
    let resolveApply: ((outcome: ViewerApplyOutcome) => void) | undefined;
    const undo = vi.fn();
    const layers: ViewerSliceAdapter<LayersViewerSnapshot> = {
      snapshot: { visibility: { tissue: true, cells: true, transcripts: true } },
      revisionKey: 'layers-initial',
      accepts: (action) => action.type === 'layers.set_visibility',
      wouldChange: () => true,
      apply: () =>
        new Promise((resolve) => {
          resolveApply = resolve;
        }),
    };
    const controller = new ViewerActionController({ datasetUuid: 'dataset-1', layers });

    const pending = controller.dispatch(envelope(visibilityAction(false)));
    controller.updateBindings({
      datasetUuid: 'dataset-1',
      layers,
      gallery: galleryBinding(),
    });
    resolveApply?.({ changed: true, undo });

    await expect(pending).resolves.toMatchObject({
      status: 'stale',
      previousRevision: 0,
      revision: 2,
      undoAvailable: false,
      error: { code: 'stale_revision' },
    });
    expect(controller.getCanUndo()).toBe(false);
    await expect(controller.undo(2)).resolves.toMatchObject({ status: 'unavailable' });
  });

  it('treats every adapter-declared slice as part of one intentional commit', async () => {
    let resolveApply: ((outcome: ViewerApplyOutcome) => void) | undefined;
    const initialLayers: ViewerSliceAdapter<LayersViewerSnapshot> = {
      snapshot: { visibility: { tissue: true, cells: true, transcripts: true } },
      revisionKey: 'layers-initial',
      accepts: (action) => action.type === 'layers.set_visibility',
      wouldChange: () => true,
      affectedSlices: () => ['layers', 'gallery'],
      apply: () =>
        new Promise((resolve) => {
          resolveApply = resolve;
        }),
    };
    const controller = new ViewerActionController({
      datasetUuid: 'dataset-1',
      layers: initialLayers,
      gallery: galleryBinding('gallery-initial'),
    });

    const pending = controller.dispatch(envelope(visibilityAction(false)));
    controller.updateBindings({
      datasetUuid: 'dataset-1',
      layers: { ...initialLayers, revisionKey: 'layers-committed' },
      gallery: galleryBinding('gallery-committed'),
    });
    resolveApply?.({ changed: true });

    await expect(pending).resolves.toMatchObject({
      status: 'applied',
      previousRevision: 0,
      revision: 1,
    });
  });

  it('keeps readiness failures retryable instead of terminally caching them', async () => {
    let ready = false;
    const adapter: ViewerSliceAdapter<LayersViewerSnapshot> = {
      snapshot: { visibility: { tissue: true, cells: true, transcripts: true } },
      revisionKey: 'same',
      accepts: () => true,
      wouldChange: () => {
        if (!ready) throw new Error('data loader is not ready');
        return true;
      },
      apply: () => ({ changed: true }),
    };
    const controller = new ViewerActionController({ datasetUuid: 'dataset-1', layers: adapter });

    // Generic exceptions are retryable as execution failures too.
    await expect(controller.dispatch(envelope(visibilityAction(false)))).resolves.toMatchObject({
      status: 'failed',
    });
    ready = true;
    await expect(controller.dispatch(envelope(visibilityAction(false)))).resolves.toMatchObject({
      status: 'applied',
    });
  });

  it('invalidates an awaited undo when an unrelated slice commits', async () => {
    let visible = true;
    let resolveUndo: (() => void) | undefined;
    const bindings = (): ViewerAdapterBindings => {
      const layers: ViewerSliceAdapter<LayersViewerSnapshot> = {
        snapshot: {
          visibility: { tissue: true, cells: visible, transcripts: true },
        },
        revisionKey: String(visible),
        accepts: (action) => action.type === 'layers.set_visibility',
        wouldChange: (action) =>
          action.type === 'layers.set_visibility' && action.visibility.cells !== visible,
        apply: (action) => {
          if (action.type !== 'layers.set_visibility' || action.visibility.cells === undefined) {
            return { changed: false };
          }
          visible = action.visibility.cells;
          return {
            changed: true,
            undo: () =>
              new Promise<void>((resolve) => {
                resolveUndo = () => {
                  visible = true;
                  resolve();
                };
              }),
          };
        },
      };
      return { datasetUuid: 'dataset-1', layers };
    };
    const controller = new ViewerActionController(bindings());
    await controller.dispatch(envelope(visibilityAction(false)));
    controller.updateBindings(bindings());

    const pendingUndo = controller.undo(1);
    controller.updateBindings({ ...bindings(), gallery: galleryBinding() });
    resolveUndo?.();

    await expect(pendingUndo).resolves.toMatchObject({
      status: 'stale',
      previousRevision: 1,
      revision: 3,
      undoAvailable: false,
      error: { code: 'stale_revision' },
    });
    await expect(controller.undo(3)).resolves.toMatchObject({ status: 'unavailable' });
  });

  it('rejects malformed network payloads before routing them', async () => {
    const harness = layerHarness();
    const controller = new ViewerActionController(harness.bindings());

    const result = await controller.dispatch({
      actionId: 'bad',
      datasetUuid: 'dataset-1',
      baseRevision: 0,
      reason: '',
      requiresConfirmation: false,
      action: { type: 'cells.set_style', opacity: Number.NaN },
    });

    expect(result.status).toBe('rejected');
    expect(result.error?.code).toBe('invalid_action');
    expect(harness.applyCount).toBe(0);
  });

  it('reports busy while an asynchronous action is in flight', async () => {
    let resolveApply: (() => void) | undefined;
    const adapter: ViewerSliceAdapter<LayersViewerSnapshot> = {
      snapshot: { visibility: { tissue: true, cells: true, transcripts: true } },
      revisionKey: 'initial',
      accepts: () => true,
      wouldChange: () => true,
      apply: () =>
        new Promise((resolve) => {
          resolveApply = () => resolve({ changed: true });
        }),
    };
    const controller = new ViewerActionController({ datasetUuid: 'dataset-1', layers: adapter });
    const first = controller.dispatch(envelope(visibilityAction(false)));

    const second = await controller.dispatch(
      envelope(visibilityAction(false), { actionId: 'action-2', baseRevision: 1 }),
    );
    expect(second.status).toBe('busy');

    resolveApply?.();
    await expect(first).resolves.toMatchObject({ status: 'applied', revision: 1 });
  });
});
