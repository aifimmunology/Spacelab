// Pure quality-filter + reservoir-downsample step used by transcripts.worker.ts.
// Kept free of worker globals and zarr fetching so it can be unit-tested directly;
// `rng` is injectable so tests can seed the reservoir sampling.

export interface FilterSampleInput {
  /** Flat [x0, y0, x1, y1, ...] positions for all points. */
  posData: Float32Array;
  /** Per-point quality scores, aligned with posData pairs. */
  qData: Float32Array | Float64Array | Uint8Array;
  /** Total number of points (positions.shape[0]). */
  totalPoints: number;
  /** Minimum quality score to keep a point. */
  transcriptQualityScoreThreshold: number;
  /** Reservoir size: max points kept after downsampling. */
  maxPointsPerTranscript: number;
  /** Multiplier applied to positions to match the OME-TIFF pixel space. */
  omeTiffScaleFactor: number;
  /** Uniform [0,1) source, defaults to Math.random (injectable for tests). */
  rng?: () => number;
}

export interface FilterSampleResult {
  transcriptPositions: Float32Array;
  transcriptQScores: Float32Array | Float64Array | Uint8Array;
  /** Points passing the quality threshold BEFORE downsampling. */
  nTotalTranscripts: number;
  /** Points kept AFTER downsampling. */
  nDownsampledTranscripts: number;
  isDownsampled: boolean;
}

export function filterAndSampleTranscripts({
  posData,
  qData,
  totalPoints,
  transcriptQualityScoreThreshold,
  maxPointsPerTranscript,
  omeTiffScaleFactor,
  rng = Math.random,
}: FilterSampleInput): FilterSampleResult {
  const k = maxPointsPerTranscript;
  const scale = omeTiffScaleFactor;

  const maxOut = Math.min(totalPoints, k);
  const posOut = new Float32Array(maxOut * 2);
  const qOut = new (qData.constructor as new (n: number) => typeof qData)(maxOut);

  let nTranscriptsPassingQuality = 0;
  let count = 0;

  // filter by quality score, downsample, if needed, and scale positions to match ome-tiff scale
  for (let i = 0; i < totalPoints; i++) {
    // check quality scores first
    const score = qData[i];
    if (score < transcriptQualityScoreThreshold) continue;
    nTranscriptsPassingQuality++;

    // then downsample using reservoir sampling if needed
    // Because posData is flat, x is at [i * 2] and y is at [i * 2 + 1]
    if (count < k) {
      posOut[count * 2] = posData[i * 2] * scale;
      posOut[count * 2 + 1] = posData[i * 2 + 1] * scale;
      qOut[count] = score;
    } else {
      const r = Math.floor(rng() * (count + 1));
      if (r < k) {
        posOut[r * 2] = posData[i * 2] * scale;
        posOut[r * 2 + 1] = posData[i * 2 + 1] * scale;
        qOut[r] = score;
      }
    }
    count++;
  }

  const finalCount = Math.min(count, k);
  const finalPos = count < k ? posOut.slice(0, finalCount * 2) : posOut;
  const finalQ = count < k ? qOut.slice(0, finalCount) : qOut;

  return {
    transcriptPositions: finalPos,
    transcriptQScores: finalQ,
    nTotalTranscripts: nTranscriptsPassingQuality,
    nDownsampledTranscripts: finalCount,
    isDownsampled: count > k,
  };
}
