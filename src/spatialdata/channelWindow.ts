// Default contrast window for a channel with none recorded. Starts from the
// allen prep script's rule (finalize_zarr_metadata_and_thumbnail: start at the
// 1st percentile, slider bounds at 0.66x the data's min/max) but ends at the
// 99.9th percentile, not the 99th: the window is computed on a downsampled
// level, and spatialdata builds pyramids by averaging, which pulls bright
// features down — p99 there sits 30–50% below full-resolution p99, which blew
// out the tissue. p99.9 is also the thumbnail's stretch.

const LOW_PERCENTILE = 1;
const HIGH_PERCENTILE = 99.9;

export interface ChannelWindow {
  min: number;
  max: number;
  start: number;
  end: number;
}

// numpy's default ('linear') percentile over sorted values.
const percentileSorted = (sorted: ArrayLike<number>, p: number): number => {
  if (sorted.length === 0) return 0;
  const rank = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo);
};

// The same linear interpolation over a histogram of integer values, which
// avoids sorting millions of pixels. Exact for integer data.
const percentileHistogram = (hist: Uint32Array, n: number, p: number): number => {
  const rank = (p / 100) * (n - 1);
  const lo = Math.floor(rank);
  let lower = -1;
  let cum = 0;
  for (let v = 0; v < hist.length; v++) {
    cum += hist[v];
    if (lower === -1 && cum > lo) lower = v;
    if (cum > lo + 1 || (cum > lo && lo + 1 >= n)) {
      return lower + (v - lower) * (rank - lo);
    }
  }
  return lower === -1 ? 0 : lower;
};

export const channelWindow = (data: ArrayLike<number>): ChannelWindow => {
  const n = data.length;
  if (n === 0) return { min: 0, max: 0, start: 0, end: 1 };

  let start: number;
  let end: number;
  let min = Infinity;
  let max = -Infinity;
  if (data instanceof Uint8Array || data instanceof Uint16Array) {
    const hist = new Uint32Array(data instanceof Uint8Array ? 256 : 65536);
    for (let i = 0; i < n; i++) hist[data[i]]++;
    for (let v = 0; v < hist.length; v++) {
      if (hist[v]) {
        min = v;
        break;
      }
    }
    for (let v = hist.length - 1; v >= 0; v--) {
      if (hist[v]) {
        max = v;
        break;
      }
    }
    start = percentileHistogram(hist, n, LOW_PERCENTILE);
    end = percentileHistogram(hist, n, HIGH_PERCENTILE);
  } else {
    const sorted = Float64Array.from(data).sort();
    min = sorted[0];
    max = sorted[n - 1];
    start = percentileSorted(sorted, LOW_PERCENTILE);
    end = percentileSorted(sorted, HIGH_PERCENTILE);
  }
  if (start === end) end = start + 1;
  // The slider must reach the default window, or the window is clamped to it.
  return {
    min: Math.min(Math.trunc(min * 0.66), Math.floor(start)),
    max: Math.max(Math.trunc(max * 0.66), Math.ceil(end)),
    start,
    end,
  };
};
