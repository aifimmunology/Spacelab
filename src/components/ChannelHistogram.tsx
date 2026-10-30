import React, { useEffect, useId, useMemo, useState } from 'react';
import { Box } from '@mui/material';

import { histogramBinIndex } from '../utils/functions';

// Intensity histograms are read from the finest pyramid level within this
// budget (~2 MB per uint16 channel): plenty of pixels to eyeball a distribution,
// and only fetched when a marker's contrast controls are opened.
const MAX_HISTOGRAM_PIXELS = 1024 * 1024;
// Binning stride cap, for a single-scale image whose only level is huge.
const MAX_HISTOGRAM_SAMPLES = 1 << 20;
const BINS = 64;

// Pixel counts per bin over [min, max]; out-of-range values land in the end bins
// so a saturated or zero-heavy channel still shows its spike.
export function intensityHistogram(
  data: ArrayLike<number>,
  min: number,
  max: number,
  bins: number,
): Uint32Array {
  const counts = new Uint32Array(bins);
  if (!(max > min)) return counts;
  const stride = Math.max(1, Math.ceil(data.length / MAX_HISTOGRAM_SAMPLES));
  for (let i = 0; i < data.length; i += stride) {
    const v = data[i];
    if (Number.isFinite(v)) counts[histogramBinIndex(v, min, max, bins)]++;
  }
  return counts;
}

// One fetch per image level array, channel and range; a few hundred bytes each.
const cache = new WeakMap<object, Map<string, Promise<Uint32Array>>>();

function loadHistogram(levels: any[], channel: number, min: number, max: number) {
  let byKey = cache.get(levels);
  if (!byKey) {
    byKey = new Map();
    cache.set(levels, byKey);
  }
  const key = `${channel}:${min}:${max}`;
  const cached = byKey.get(key);
  if (cached) return cached;

  // Levels run finest first; fall back to the coarsest.
  const level =
    levels.find((lv) => {
      const [h, w] = lv.shape.slice(-2);
      return h * w <= MAX_HISTOGRAM_PIXELS;
    }) ?? levels[levels.length - 1];
  // Every non-spatial axis needs an index (the allen image is [t, c, z, y, x]).
  const selection: Record<string, number> = {};
  for (const label of level.labels as string[]) {
    if (label !== 'x' && label !== 'y') selection[label] = label === 'c' ? channel : 0;
  }
  const pending: Promise<Uint32Array> = level
    .getRaster({ selection })
    .then((raster: { data: ArrayLike<number> }) => intensityHistogram(raster.data, min, max, BINS));
  byKey.set(key, pending);
  pending.catch(() => byKey.delete(key));
  return pending;
}

interface ChannelHistogramProps {
  levels: any[] | null;
  channel: number;
  // Slider range, so the bins line up with the slider track below.
  min: number;
  max: number;
  // Current contrast window; the part outside it is drawn muted.
  range: [number, number];
  color: [number, number, number];
  height?: number;
}

// Compact intensity distribution for one image channel. Bar heights are the
// square root of the counts: background pixels dwarf the signal, so linear bars
// would show one spike at 0, while log bars make every bin look nearly full.
function ChannelHistogram({
  levels,
  channel,
  min,
  max,
  range,
  color,
  height = 28,
}: ChannelHistogramProps) {
  const [counts, setCounts] = useState<Uint32Array | null>(null);
  // useId's punctuation isn't safe inside url(#…).
  const clipId = `hist-${useId().replace(/[^\w-]/g, '')}`;

  useEffect(() => {
    setCounts(null);
    if (!levels?.length) return;
    let live = true;
    loadHistogram(levels, channel, min, max)
      .then((c) => live && setCounts(c))
      .catch((err) => console.warn(`histogram for channel ${channel} failed`, err));
    return () => {
      live = false;
    };
  }, [levels, channel, min, max]);

  const path = useMemo(() => {
    if (!counts) return null;
    let peak = 0;
    for (const c of counts) peak = Math.max(peak, c);
    const norm = Math.sqrt(peak) || 1;
    let d = 'M0 1';
    counts.forEach((c, i) => {
      const y = 1 - Math.sqrt(c) / norm;
      d += `L${i} ${y}L${i + 1} ${y}`;
    });
    return `${d}L${counts.length} 1Z`;
  }, [counts]);

  const span = max - min || 1;
  const x0 = Math.max(0, ((range[0] - min) / span) * BINS);
  const x1 = Math.min(BINS, ((range[1] - min) / span) * BINS);
  const [r, g, b] = color;

  return (
    <Box
      aria-hidden
      sx={{
        height,
        color: 'text.secondary',
        borderBottom: '1px solid',
        borderColor: 'divider',
        opacity: path ? 1 : 0,
        transition: 'opacity 250ms ease-out',
      }}
    >
      {path && (
        <svg
          aria-hidden="true"
          width="100%"
          height="100%"
          viewBox={`0 0 ${BINS} 1`}
          preserveAspectRatio="none"
          style={{ display: 'block' }}
        >
          <defs>
            <clipPath id={clipId}>
              <rect x={x0} y={0} width={Math.max(0, x1 - x0)} height={1} />
            </clipPath>
          </defs>
          <path d={path} fill="currentColor" opacity={0.22} />
          <path
            d={path}
            fill={`rgb(${r}, ${g}, ${b})`}
            opacity={0.85}
            clipPath={`url(#${clipId})`}
          />
        </svg>
      )}
    </Box>
  );
}

export default React.memo(ChannelHistogram);
