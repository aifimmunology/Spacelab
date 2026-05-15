/* eslint-disable no-restricted-globals */

// web worker to load transcript point positions from zarr store
// Transcripts are first fetched from zarr, then filtered for the selected quality score. 
// After quality filtering, if downsampling is needed based on maxPointsPerTranscript, reservoir sampling is applied.

import { openArray, NestedArray } from 'zarr';

const ctx: Worker = self as any;

ctx.onmessage = async (e: MessageEvent) => {
  const {
    ROOT_URL,
    transcriptSelection,
    transcriptQualityScoreThreshold,
    maxPointsPerTranscript,
    omeTiffScaleFactor,
    uuid,
  } = e.data;

  try {
    // promoses from zarr includes positions and quality scores
    const loadPromises = transcriptSelection.map(async (sel: any) => {
      const [positionsZ, qScoresZ] = await Promise.all([
        openArray({ store: `${ROOT_URL}/${uuid}-spatial-viz.zarr/transformed_transcripts.zarr/positions/${sel.value}/` }),
        openArray({ store: `${ROOT_URL}/${uuid}-spatial-viz.zarr/transformed_transcripts.zarr/q_scores/${sel.value}/` }),
      ]);

      const [positions, qScores] = (await Promise.all([
        positionsZ.get(null),
        qScoresZ.get(null),
      ])) as [NestedArray<Float32Array>, NestedArray<Uint8Array>];

      return {
        transcriptName: sel.label,
        transcriptIndex: sel.value,
        positions: positions.data as Float32Array,
        qScores: qScores.data as Float32Array | Float64Array | Uint8Array,
      };
    });

    const allData = await Promise.all(loadPromises);
    const out: any = {};
    const transferList: ArrayBuffer[] = [];

    // process each transcript's data
    for (const item of allData) {
      const { transcriptName, transcriptIndex, positions, qScores } = item;
      const totalPoints = positions.length;
      const k = maxPointsPerTranscript;

      const scale = omeTiffScaleFactor;

      const maxOut = Math.min(totalPoints, k);
      const posOut = new Float32Array(maxOut * 2);
      const qOut = new (qScores.constructor as any)(maxOut);

      let nTranscriptsPassingQuality = 0;
      let count = 0;

      // filter by quality score, downsample, if needed, and scale positions to match ome-tiff scale
      for (let i = 0; i < totalPoints; i++) {

        // check quality scores first
        const score = qScores[i];
        if (score < transcriptQualityScoreThreshold) continue;
        nTranscriptsPassingQuality++;

        // then downsample using reservoir sampling if needed
        if (count < k) {
          const p = positions[i];
          posOut[count * 2] = p[0] * scale;
          posOut[count * 2 + 1] = p[1] * scale;
          qOut[count] = score;
        } else {
          const r = Math.floor(Math.random() * (count + 1));
          if (r < k) {
            const p = positions[i];
            posOut[r * 2] = p[0] * scale;
            posOut[r * 2 + 1] = p[1] * scale;
            qOut[r] = score;
          }
        }
        count++;
      }

      const finalCount = Math.min(count, k);
      const finalPos = count < k ? posOut.slice(0, finalCount * 2) : posOut;
      const finalQ = count < k ? qOut.slice(0, finalCount) : qOut;

      transferList.push(finalPos.buffer);
      transferList.push(finalQ.buffer);

      out[transcriptName] = {
        transcriptPositions: finalPos, // the actual transcript positions: Float32Array of [x1, y1, x2, y2, ...]
        transcriptQScores: finalQ, // the quality scores of each transcript: Uint8Array of [q1, q2, ...]
        transcriptIndex: transcriptIndex, // index of the transcript from zarr
        nTotalTranscripts: nTranscriptsPassingQuality, // number of transcripts passing quality threshold BEFORE downsampling
        nDownsampledTranscripts: finalCount, // number of transcripts passing quality threshold AFTER downsampling
        isDownsampled: count > k, // whether downsampling was applied
      };
    }

    ctx.postMessage({ type: 'SUCCESS', payload: out }, { transfer: transferList });

  } catch (err) {
    ctx.postMessage({ type: 'ERROR', payload: 'Failed to load transcript positions' });
  }
};