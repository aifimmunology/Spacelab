/* eslint-disable no-restricted-globals */

// web worker to load transcript point positions from zarr store
// Transcripts are first fetched from zarr, then filtered for the selected quality score. 
// After quality filtering, if downsampling is needed based on maxPointsPerTranscript, reservoir sampling is applied.

import * as zarr from 'zarrita';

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
    // promises from zarr includes positions and quality scores
    const loadPromises = transcriptSelection.map(async (sel: any) => {

      const posStore = new zarr.FetchStore(`${ROOT_URL}/${uuid}-spatial-viz.zarr/transcripts/positions/${sel.value}/`);
      const qStore = new zarr.FetchStore(`${ROOT_URL}/${uuid}-spatial-viz.zarr/transcripts/q_scores/${sel.value}/`);

      const [positionsZ, qScoresZ] = await Promise.all([
        zarr.open(posStore, { kind: 'array' }),
        zarr.open(qStore, { kind: 'array' }),
      ]);

      const [positions, qScores] = await Promise.all([
        zarr.get(positionsZ),
        zarr.get(qScoresZ),
      ]);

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

      // Zarrita exposes the raw, flat, 1D typed arrays here
      const posData = positions.data as Float32Array;
      const qData = qScores.data as Float32Array | Float64Array | Uint8Array;

      // positions.shape[0] gives us 'N', the total number of transcripts
      const totalPoints = positions.shape[0];
      const k = maxPointsPerTranscript;

      const scale = omeTiffScaleFactor;

      const maxOut = Math.min(totalPoints, k);
      const posOut = new Float32Array(maxOut * 2);
      const qOut = new (qData.constructor as any)(maxOut);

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
          const r = Math.floor(Math.random() * (count + 1));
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
    console.error(err);
    ctx.postMessage({ type: 'ERROR', payload: 'Failed to load transcript positions' });
  }
};