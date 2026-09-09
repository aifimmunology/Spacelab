import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ViewerActionController } from './controller';
import type { ViewerAdapterBindings } from './types';
import { useViewerAdapter } from './useViewerAdapter';

const bindings: ViewerAdapterBindings = { datasetUuid: 'dataset-1' };

const Harness = () => {
  const viewer = useViewerAdapter(bindings);
  return createElement('span', null, `${viewer.snapshot.datasetUuid}:${viewer.snapshot.revision}`);
};

describe('useViewerAdapter', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not publish bindings by mutating the controller during render', () => {
    const updateBindings = vi.spyOn(ViewerActionController.prototype, 'updateBindings');

    expect(renderToStaticMarkup(createElement(Harness))).toBe('<span>dataset-1:0</span>');
    expect(updateBindings).not.toHaveBeenCalled();
  });
});
