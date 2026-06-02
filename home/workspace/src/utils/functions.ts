import { openArray, openGroup } from 'zarr';
import CustomLoadingCircle from '../ui/loading'

/**
 * For more info, see:
 * https://www.10xgenomics.com/support/software/xenium-onboard-analysis/latest/advanced/xoa-output-zarr#cellID
 */
export function encodeCellIdToStr(cellIdPrefix: number, datasetSuffix: number = 1): string {
  // convert prefix to 8-character hex string
  const hexStr = cellIdPrefix.toString(16).padStart(8, '0');

  // shift hex chars from [0-9a-f] to [a-p]
  const hexToShifted: Record<string, string> = {
    '0': 'a', '1': 'b', '2': 'c', '3': 'd',
    '4': 'e', '5': 'f', '6': 'g', '7': 'h',
    '8': 'i', '9': 'j', 'a': 'k', 'b': 'l',
    'c': 'm', 'd': 'n', 'e': 'o', 'f': 'p'
  };

  const shiftedStr = Array.from(hexStr).map(char => {
    const shifted = hexToShifted[char.toLowerCase()];
    if (!shifted) {
      throw new Error(`Invalid hex character '${char}' in cell ID prefix`);
    }
    return shifted;
  }).join('');

  return `${shiftedStr}-${datasetSuffix}`;
}


/**
 * Format a distance in micrometers for the scale-bar legend.
 * Uses one decimal place for mm (e.g. 1.2 mm, 1.1 mm), and whole
 * numbers for μm and nm.
 */
export const formatScaleBarDistance = (distanceUm: number): string => {
  if (distanceUm >= 1000) {
    return `${(distanceUm / 1000).toFixed(1)} mm`;
  } else if (distanceUm < 1) {
    return `${Math.round(distanceUm * 1000)} nm`;
  } else {
    return `${Math.round(distanceUm)} μm`;
  }
};

export const rgbToHex = (r: number, g: number, b: number): string => {
  return "#" + (1 << 24 | r << 16 | g << 8 | b).toString(16).slice(1).toUpperCase();
};

export const hexToRgb = (hex: string): [number, number, number] => {
  const bigint = parseInt(hex.replace('#', ''), 16);
  return [(bigint >> 16) & 255, (bigint >> 8) & 255, bigint & 255];
};


export function separateGroups(codes: Uint8Array): Record<number, number[]> {
  // separate array of cell codes by annotation group/label
  // codes is a int encoded label
  // cats are the string labels for each code index
  const indexObj = {} as Record<number, number[]>;

  for (let i = 0, len = codes.length; i < len; i++) {
    const value = codes[i];
    (indexObj[value] ??= []).push(i);
  }

  return indexObj;
}


// given object of data {0: [1, 2, 3], 1: [8, 9], ...} and object of bools for each key
// {0: true, 1: false, ...}, return the total length of keys of the first object if true
// in the second object (result: 3, since 0 is true and len=3, and 1 is false and len=2).
export const sumCellCountsOfVisibleGroups = (
  counts: { [key: number]: number[] },
  visibility: { [key: number]: boolean }
): number => {
  return Object.entries(counts).reduce((acc, [key, arr]) => {
    return visibility[+key] ? acc + arr.length : acc;
  }, 0);
};



export const getPolygonTooltip = (info: any) => {
  if (info.picked) {
    // create or update tooltip
    const tooltip = document.getElementById('deckgl-tooltip') || (() => {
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

    tooltip.innerHTML = `${info.layer.id}`;

    tooltip.style.left = `${info.x + 10}px`;
    tooltip.style.top = `${info.y}px`;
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
    const tooltip = document.getElementById('deckgl-tooltip') || (() => {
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
    tooltip.style.left = `${info.x + 10}px`;
    tooltip.style.top = `${info.y + 10}px`;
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
    store: `${ROOT_URL}`, path: `/cells.zarr/cell_summary`
  });
  const attrs = await arr.attrs.asObject();
  const colDescriptors = attrs['column_descriptions'];
  const values = await arr.get([index])

  const parentAttrs = await openGroup(`${ROOT_URL}/cells.zarr`)
  const parentAttrsObj = await parentAttrs.attrs.asObject();
  const methodsArr = await openArray({
    store: `${ROOT_URL}`, path: `/cells.zarr//polygon_sets/0/method`
  });
  const methodVal = await methodsArr.get([index]);
  const textSegMethod = parentAttrsObj['segmentation_methods'][methodVal as any]

  //@ts-ignore
  const zipped = colDescriptors.map((desc, i) => `${desc}: ${values.data[i]}`);
  zipped.push(`Segmentation method: ${textSegMethod}`)

  //@ts-ignore
  const htmlString = zipped.map(line => `<div>${line}</div>`).join("");

  return htmlString;

};


export const getPolygonInfoOnClick = async (info: any, ROOT_URL: string) => {
  if (info.object !== undefined) {
    // Create or update tooltip
    const tooltip = document.getElementById('deckgl-tooltip') || (() => {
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
    tooltip.style.left = `${info.x + 10}px`;
    tooltip.style.top = `${info.y - 0}px`;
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

