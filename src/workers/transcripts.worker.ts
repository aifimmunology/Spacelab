// web worker to load transcript point positions from zarr store
// Transcripts are first fetched from zarr, then filtered for the selected quality score.
// After quality filtering, if downsampling is needed based on maxPointsPerTranscript,
// reservoir sampling is applied. The filter/downsample step lives in
// transcriptsProcessing.ts (unit-tested); this file fetches from zarr and posts results.
// The group is the allen transcripts/ or a SpatialData points.zarr (same layout).

import * as zarr from 'zarrita';
import { filterAndSampleTranscripts } from './transcriptsProcessing';
import { transformFlatInPlace } from '../utils/affine';

const ctx: Worker = self as any;

ctx.onmessage = async (e: MessageEvent) => {
  const {
    transcriptsUrl,
    toWorld,
    transcriptSelection,
    transcriptQualityScoreThreshold,
    maxPointsPerTranscript,
  } = e.data;

  try {
    // promises from zarr includes positions and quality scores
    const loadPromises = transcriptSelection.map(async (sel: any) => {
      const posStore = new zarr.FetchStore(`${transcriptsUrl}/positions/${sel.value}/`);
      const qStore = new zarr.FetchStore(`${transcriptsUrl}/q_scores/${sel.value}/`);

      const [positionsZ, qScoresZ] = await Promise.all([
        zarr.open(posStore, { kind: 'array' }),
        zarr.open(qStore, { kind: 'array' }),
      ]);

      const [positions, qScores] = await Promise.all([zarr.get(positionsZ), zarr.get(qScoresZ)]);

      return {
        transcriptName: sel.label,
        transcriptIndex: sel.value,
        // Zarrita returns a wrapper object { data, shape, stride }.
        // We pass the whole object so we can use the shape later.
        positions: positions,
        qScores: qScores,
      };
    });

    const allData = await Promise.all(loadPromises);
    const out: any = {};
    const transferList: ArrayBuffer[] = [];

    // process each transcript's data
    for (const item of allData) {
      const { transcriptName, transcriptIndex, positions, qScores } = item;

      const sampled = filterAndSampleTranscripts({
        // Zarrita exposes the raw, flat, 1D typed arrays here
        posData: positions.data as Float32Array,
        qData: qScores.data as Float32Array | Float64Array | Uint8Array,
        // positions.shape[0] gives us 'N', the total number of transcripts
        totalPoints: positions.shape[0],
        transcriptQualityScoreThreshold,
        maxPointsPerTranscript,
        omeTiffScaleFactor: 1, // only the kept points are moved, below
      });
      transformFlatInPlace(sampled.transcriptPositions, toWorld);

      transferList.push(sampled.transcriptPositions.buffer as ArrayBuffer);
      transferList.push(sampled.transcriptQScores.buffer as ArrayBuffer);

      out[transcriptName] = {
        transcriptPositions: sampled.transcriptPositions, // Float32Array of [x1, y1, x2, y2, ...]
        transcriptQScores: sampled.transcriptQScores, // the quality scores of each transcript
        transcriptIndex: transcriptIndex, // index of the transcript from zarr
        nTotalTranscripts: sampled.nTotalTranscripts, // passing quality threshold BEFORE downsampling
        nDownsampledTranscripts: sampled.nDownsampledTranscripts, // kept AFTER downsampling
        isDownsampled: sampled.isDownsampled, // whether downsampling was applied
      };
    }

    ctx.postMessage({ type: 'SUCCESS', payload: out }, { transfer: transferList });
  } catch (err) {
    console.error(err);
    ctx.postMessage({ type: 'ERROR', payload: 'Failed to load transcript positions' });
  }
};
