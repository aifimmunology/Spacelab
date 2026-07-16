import { openArray, openGroup } from 'zarr';
import CustomLoadingCircle from '../ui/Loading'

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

/**
 * Snap a raw µm distance to a "nice" single-significant-figure value
 * (…, 2 mm, 1 mm, 900 µm, 800 µm, …, 10 µm, 900 nm, …) so the scale bar always
 * reads as a clean round number. Returns the snapped distance (in µm) — which the
 * bar's pixel length is derived from — alongside its formatted label.
 */
export const niceScaleBarDistance = (
  distanceUm: number
): { distanceUm: number; label: string } => {
  if (!(distanceUm > 0) || !isFinite(distanceUm)) {
    return { distanceUm: 0, label: '… μm' };
  }
  const pow = Math.pow(10, Math.floor(Math.log10(distanceUm)));
  const lead = Math.round(distanceUm / pow); // leading digit, 1..10
  const nice = lead * pow;

  let label: string;
  if (nice >= 1000) {
    label = `${Math.round(nice / 1000)} mm`;
  } else if (nice < 1) {
    label = `${Math.round(nice * 1000)} nm`;
  } else {
    label = `${Math.round(nice)} μm`;
  }
  return { distanceUm: nice, label };
};

export const rgbToHex = (r: number, g: number, b: number): string => {
  return "#" + (1 << 24 | r << 16 | g << 8 | b).toString(16).slice(1).toUpperCase();
};

/**
 * 5-stop viridis palette (dark purple -> yellow). Shared by the transcripts
 * density heatmap and continuous cell-annotation coloring/legends.
 */
export const VIRIDIS_STOPS: [number, number, number][] = [
  [68, 1, 84],
  [62, 74, 137],
  [38, 130, 142],
  [39, 176, 105],
  [224, 227, 30],
];

/**
 * Map t in [0,1] to an interpolated RGB color over an arbitrary ordered list of
 * color stops (low -> high). Generalizes the viridis interpolation so a custom
 * continuous scale can reuse the exact same logic (smoothed to be linear).
 */
export const interpolateStops = (
  t: number,
  stops: [number, number, number][] = VIRIDIS_STOPS
): [number, number, number] => {
  // A single (or empty) stop list has nothing to interpolate; return it as-is.
  if (!stops || stops.length < 2) return stops?.[0] ?? [128, 128, 128];
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
  const segments = stops.length - 1;
  const scaled = clamped * segments;
  const i = Math.min(Math.floor(scaled), segments - 1);
  const f = scaled - i;
  const [r0, g0, b0] = stops[i];
  const [r1, g1, b1] = stops[i + 1];
  return [
    Math.round(r0 + (r1 - r0) * f),
    Math.round(g0 + (g1 - g0) * f),
    Math.round(b0 + (b1 - b0) * f),
  ];
};

/** Map t in [0,1] to an interpolated viridis RGB color. */
export const viridisColor = (t: number): [number, number, number] =>
  interpolateStops(t, VIRIDIS_STOPS);

/**
 * Map a continuous value to a color over [min, max] using the given stops
 * (viridis by default). Returns gray for NaN/non-finite values; uses the mid
 * color when min === max.
 */
export const valueToScale = (
  value: number,
  min: number,
  max: number,
  stops: [number, number, number][] = VIRIDIS_STOPS
): [number, number, number] => {
  if (!Number.isFinite(value)) return [128, 128, 128];
  if (max === min || !Number.isFinite(max) || !Number.isFinite(min)) {
    return interpolateStops(0.5, stops);
  }
  return interpolateStops((value - min) / (max - min), stops);
};

/**
 * Map a continuous value to a viridis color over [min, max].
 * Returns gray for NaN/non-finite values; uses the mid color when min === max.
 */
export const valueToViridis = (
  value: number,
  min: number,
  max: number
): [number, number, number] => valueToScale(value, min, max, VIRIDIS_STOPS);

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



/** Compact numeric formatting for continuous values (legends, tooltips). */
export const formatContinuousValue = (v: number): string => {
  if (!Number.isFinite(v)) return '—';
  if (v === 0) return '0';
  const abs = Math.abs(v);
  if (abs >= 1000 || abs < 0.01) return v.toExponential(2);
  return Number(v.toPrecision(3)).toString();
};

export const getPolygonTooltip = (info: any, displayText?: string) => {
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

    tooltip.innerHTML = displayText ?? `${info.layer.id}`;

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

