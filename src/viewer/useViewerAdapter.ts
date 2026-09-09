import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef } from 'react';

import { ViewerActionController } from './controller';
import type {
  CapabilityQuery,
  ViewerActionEnvelope,
  ViewerAdapter,
  ViewerAdapterBindings,
} from './types';

export const useViewerAdapter = (bindings: ViewerAdapterBindings): ViewerAdapter => {
  const [controllerVersion, notifyChange] = useReducer((value: number) => value + 1, 0);
  const controllerRef = useRef<ViewerActionController | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = new ViewerActionController(bindings, notifyChange);
  }
  const controller = controllerRef.current;
  useLayoutEffect(() => controller.updateBindings(bindings), [bindings, controller]);
  useEffect(() => () => controller.dispose(), [controller]);

  const dispatch = useCallback(
    (envelope: ViewerActionEnvelope, options?: { confirmed?: boolean }) =>
      controller.dispatch(envelope, options),
    [controller],
  );
  const getSnapshot = useCallback(() => controller.getSnapshot(), [controller]);
  const undo = useCallback(
    (expectedRevision?: number, expectedActionId?: string) =>
      controller.undo(expectedRevision, expectedActionId),
    [controller],
  );
  const searchCapabilities = useCallback(
    (query: CapabilityQuery) => controller.searchCapabilities(query),
    [controller],
  );

  const revision = controller.getRevision();
  const canUndo = controller.getCanUndo();
  const snapshot = useMemo(
    () => controller.getSnapshot(),
    [controller, controllerVersion, revision],
  );
  return useMemo(
    () => ({
      snapshot,
      getSnapshot,
      canUndo,
      dispatch,
      undo,
      searchCapabilities,
    }),
    [canUndo, dispatch, getSnapshot, searchCapabilities, snapshot, undo],
  );
};
