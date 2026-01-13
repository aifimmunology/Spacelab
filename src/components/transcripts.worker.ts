/* eslint-disable no-restricted-globals */
import { openArray } from 'zarr'; 

const ctx: Worker = self as any;

ctx.onmessage = async (e: MessageEvent) => {
  const {
    ROOT_URL,
    transcriptSelection,
    transcriptQualityScoreThreshold,
    maxPointsPerTranscript,
    omeTiffScaleFactor, 
  } = e.data;

  try {
    const loadPromises = transcriptSelection.map(async (sel: any) => {
      const [positionsZ, qScoresZ] = await Promise.all([
        openArray({ store: `${ROOT_URL}/transformed_transcripts.zarr/positions/${sel.value}/` }),
        openArray({ store: `${ROOT_URL}/transformed_transcripts.zarr/q_scores/${sel.value}/` }),
      ]);

      const [positions, qScores] = await Promise.all([
        positionsZ.get(null),
        qScoresZ.get(null),
      ]);

      return {
        transcriptName: sel.label,
        transcriptIndex: sel.value,

        //@ts-ignore
        positions: positions.data as Float32Array[], 

        //@ts-ignore
        qScores: qScores.data as Float32Array | Float64Array | Uint8Array,
      };
    });

    const allData = await Promise.all(loadPromises);
    const out: any = {};
    const transferList: ArrayBuffer[] = []; 

    for (const item of allData) {
      const { transcriptName, transcriptIndex, positions, qScores } = item;
      const totalPoints = qScores.length;
      const k = maxPointsPerTranscript;
      
      // Use the passed factor
      const scale = omeTiffScaleFactor; 

      const maxOut = Math.min(totalPoints, k);
      const posOut = new Float32Array(maxOut * 2);
      const qOut = new (qScores.constructor as any)(maxOut);

      let count = 0;

      for (let i = 0; i < totalPoints; i++) {
        const score = qScores[i];
        if (score < transcriptQualityScoreThreshold) continue;

        if (count < k) {
          const p = positions[i];
          // Scaling happens here to keep the main thread fast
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
        transcriptPositions: finalPos,
        transcriptQScores: finalQ,
        transcriptIndex,
        nTotalTranscripts: totalPoints,
        nDownsampledTranscripts: finalCount,
        isDownsampled: count > k,
      };
    }

    ctx.postMessage({ type: 'SUCCESS', payload: out }, { transfer: transferList });

  } catch (err) {
    ctx.postMessage({ type: 'ERROR', payload: 'Failed to load transcript positions' });
  }
};