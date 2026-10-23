// DOM tooltip + zarr-backed click-info helpers for the deck.gl layers.
// Split out of functions.ts so that module stays pure (and unit-testable in a
// node environment without a DOM).

import { openArray, openGroup } from 'zarr';

// The tooltip is a bare div appended to <body>, so it outlives the DeckGL canvas
// that spawned it — hiding it only sets display:none and leaves the node in the
// DOM. Callers that leave the canvas (e.g. returning to the tissue-select page)
// use this to drop it entirely; the next hover recreates it.
export const removeDeckTooltip = () => {
  document.getElementById('deckgl-tooltip')?.remove();
};

// info.x/y are relative to the deck canvas, but the tooltip is positioned on
// <body>; with a second pane beside the tissue the canvas no longer starts at
// the page origin.
const canvasOrigin = (info: any) => {
  const rect = info.layer?.context?.deck?.getCanvas?.()?.getBoundingClientRect();
  return { left: rect?.left ?? 0, top: rect?.top ?? 0 };
};

export const getPolygonTooltip = (info: any, displayText?: string) => {
  if (info.picked) {
    // create or update tooltip
    const tooltip =
      document.getElementById('deckgl-tooltip') ||
      (() => {
        const div = document.createElement('div');
        div.id = 'deckgl-tooltip';
        div.style.position = 'absolute';
        div.style.pointerEvents = 'none';
        div.style.backgroundColor = 'rgba(0, 0, 0, 0.8)';
        div.style.color = 'white';
        div.style.padding = '8px 12px';
        div.style.borderRadius = '5px';
        div.style.fontSize = '12px';
        div.style.fontFamily = 'monospace';
        div.style.zIndex = '1000';
        div.style.transition = 'opacity 0.2s';
        document.body.appendChild(div);
        return div;
      })();

    tooltip.innerHTML = displayText ?? `${info.layer.id}`;

    tooltip.style.left = `${info.x + canvasOrigin(info).left + 10}px`;
    tooltip.style.top = `${info.y + canvasOrigin(info).top}px`;
    tooltip.style.opacity = '1';
    tooltip.style.display = 'block';
  } else {
    // hide tooltip when not hovering
    const tooltip = document.getElementById('deckgl-tooltip');
    if (tooltip) {
      tooltip.style.opacity = '0';
      setTimeout(() => {
        tooltip.style.display = 'none';
      }, 200);
    }
  }
};

export const getCountHeatmapTooltip = (info: any, transcript: string) => {
  if (info.object !== undefined) {
    // create or update tooltip
    const tooltip =
      document.getElementById('deckgl-tooltip') ||
      (() => {
        const div = document.createElement('div');
        div.id = 'deckgl-tooltip';
        div.style.position = 'absolute';
        div.style.pointerEvents = 'none';
        div.style.backgroundColor = 'rgba(0, 0, 0, 0.8)';
        div.style.color = 'white';
        div.style.padding = '8px 12px';
        div.style.borderRadius = '5px';
        div.style.fontSize = '12px';
        div.style.fontFamily = 'monospace';
        div.style.zIndex = '1000';
        div.style.transition = 'opacity 0.2s';
        document.body.appendChild(div);
        return div;
      })();

    const count = info?.object?.count ?? 0;
    tooltip.innerHTML = `${transcript} count: ${count}`;
    tooltip.style.left = `${info.x + canvasOrigin(info).left + 10}px`;
    tooltip.style.top = `${info.y + canvasOrigin(info).top + 10}px`;
    tooltip.style.opacity = '1';
    tooltip.style.display = 'block';
  } else {
    // hide tooltip when not hovering
    const tooltip = document.getElementById('deckgl-tooltip');
    if (tooltip) {
      tooltip.style.opacity = '0';
      setTimeout(() => {
        tooltip.style.display = 'none';
      }, 200);
    }
  }
};

export const getPolygonInfoFromZarr = async (index: number, ROOT_URL: string) => {
  const arr = await openArray({
    store: `${ROOT_URL}`,
    path: `/cells.zarr/cell_summary`,
  });
  const attrs = await arr.attrs.asObject();
  const colDescriptors = attrs.column_descriptions;
  const values = await arr.get([index]);

  const parentAttrs = await openGroup(`${ROOT_URL}/cells.zarr`);
  const parentAttrsObj = await parentAttrs.attrs.asObject();
  const methodsArr = await openArray({
    store: `${ROOT_URL}`,
    path: `/cells.zarr//polygon_sets/0/method`,
  });
  const methodVal = await methodsArr.get([index]);
  const textSegMethod = parentAttrsObj.segmentation_methods[methodVal as any];

  //@ts-expect-error
  const zipped = colDescriptors.map((desc, i) => `${desc}: ${values.data[i]}`);
  zipped.push(`Segmentation method: ${textSegMethod}`);

  //@ts-expect-error
  const htmlString = zipped.map((line) => `<div>${line}</div>`).join('');

  return htmlString;
};

export const getPolygonInfoOnClick = async (info: any, ROOT_URL: string) => {
  if (info.object !== undefined) {
    // Create or update tooltip
    const tooltip =
      document.getElementById('deckgl-tooltip') ||
      (() => {
        const div = document.createElement('div');
        div.id = 'deckgl-tooltip';
        div.style.position = 'absolute';
        div.style.pointerEvents = 'none';
        div.style.backgroundColor = 'rgba(0, 0, 0, 0.8)';
        div.style.color = 'white';
        div.style.padding = '8px 12px';
        div.style.borderRadius = '4px';
        div.style.fontSize = '12px';
        div.style.fontFamily = 'monospace';
        div.style.zIndex = '1000';
        div.style.transition = 'opacity 0.2s';
        document.body.appendChild(div);
        return div;
      })();
    tooltip.innerHTML = 'test';
    const polyInfo = await getPolygonInfoFromZarr(info.index, ROOT_URL);
    tooltip.innerHTML = `${polyInfo} ${info.layer.id}`;
    tooltip.style.left = `${info.x + canvasOrigin(info).left + 10}px`;
    tooltip.style.top = `${info.y + canvasOrigin(info).top}px`;
    tooltip.style.opacity = '1';
    tooltip.style.display = 'block';
  } else {
    // Hide tooltip when not hovering
    const tooltip = document.getElementById('deckgl-tooltip');
    if (tooltip) {
      tooltip.style.opacity = '0';
      setTimeout(() => {
        tooltip.style.display = 'none';
      }, 200);
    }
  }
};
