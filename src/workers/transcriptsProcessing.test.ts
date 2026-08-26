import { describe, it, expect } from 'vitest';
import { filterAndSampleTranscripts } from './transcriptsProcessing';

// Small deterministic LCG so reservoir sampling is reproducible in tests.
function seededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function makePoints(n: number): { posData: Float32Array; qData: Float32Array } {
  const posData = new Float32Array(n * 2);
  const qData = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    posData[i * 2] = i; // x = index
    posData[i * 2 + 1] = i + 0.5; // y = index + 0.5
    qData[i] = i % 40; // quality cycles 0..39
  }
  return { posData, qData };
}

describe('filterAndSampleTranscripts', () => {
  it('keeps everything and scales positions when under the cap', () => {
    const { posData, qData } = makePoints(10);
    const res = filterAndSampleTranscripts({
      posData,
      qData,
      totalPoints: 10,
      transcriptQualityScoreThreshold: 0,
      maxPointsPerTranscript: 100,
      omeTiffScaleFactor: 2,
    });

    expect(res.isDownsampled).toBe(false);
    expect(res.nTotalTranscripts).toBe(10);
    expect(res.nDownsampledTranscripts).toBe(10);
    expect(res.transcriptPositions).toHaveLength(20);
    // positions scaled by the ome-tiff factor
    expect(res.transcriptPositions[0]).toBe(0);
    expect(res.transcriptPositions[1]).toBe(1);
    expect(res.transcriptPositions[2]).toBe(2);
    expect(res.transcriptPositions[3]).toBe(3);
  });

  it('filters out points below the quality threshold', () => {
    const { posData, qData } = makePoints(40); // qualities 0..39, one each
    const res = filterAndSampleTranscripts({
      posData,
      qData,
      totalPoints: 40,
      transcriptQualityScoreThreshold: 20,
      maxPointsPerTranscript: 100,
      omeTiffScaleFactor: 1,
    });

    expect(res.nTotalTranscripts).toBe(20); // qualities 20..39
    expect(res.nDownsampledTranscripts).toBe(20);
    for (let i = 0; i < res.transcriptQScores.length; i++) {
      expect(res.transcriptQScores[i]).toBeGreaterThanOrEqual(20);
    }
  });

  it('reservoir-samples down to the cap and reports counts', () => {
    const { posData, qData } = makePoints(1000);
    const res = filterAndSampleTranscripts({
      posData,
      qData,
      totalPoints: 1000,
      transcriptQualityScoreThreshold: 0,
      maxPointsPerTranscript: 64,
      omeTiffScaleFactor: 1,
      rng: seededRng(42),
    });

    expect(res.isDownsampled).toBe(true);
    expect(res.nTotalTranscripts).toBe(1000);
    expect(res.nDownsampledTranscripts).toBe(64);
    expect(res.transcriptPositions).toHaveLength(128);
    // every sampled point is a real input point: x is an integer index, y = x + 0.5
    for (let i = 0; i < 64; i++) {
      const x = res.transcriptPositions[i * 2];
      const y = res.transcriptPositions[i * 2 + 1];
      expect(Number.isInteger(x)).toBe(true);
      expect(y).toBe(x + 0.5);
    }
  });

  it('is deterministic for a fixed rng seed', () => {
    const run = () => {
      const { posData, qData } = makePoints(500);
      return filterAndSampleTranscripts({
        posData,
        qData,
        totalPoints: 500,
        transcriptQualityScoreThreshold: 5,
        maxPointsPerTranscript: 32,
        omeTiffScaleFactor: 1,
        rng: seededRng(7),
      });
    };
    expect(Array.from(run().transcriptPositions)).toEqual(Array.from(run().transcriptPositions));
  });

  it('reservoir sampling is roughly uniform across the stream', () => {
    // With k=100 of 10,000 points, the mean sampled index should be near the
    // stream midpoint — a biased sampler (e.g. keep-first) would fail this.
    const { posData, qData } = makePoints(10_000);
    const res = filterAndSampleTranscripts({
      posData,
      qData,
      totalPoints: 10_000,
      transcriptQualityScoreThreshold: 0,
      maxPointsPerTranscript: 100,
      omeTiffScaleFactor: 1,
      rng: seededRng(1234),
    });

    let sum = 0;
    for (let i = 0; i < 100; i++) sum += res.transcriptPositions[i * 2]; // x = original index
    const mean = sum / 100;
    expect(mean).toBeGreaterThan(3000);
    expect(mean).toBeLessThan(7000);
  });

  it('preserves the quality-score array type', () => {
    const posData = new Float32Array([1, 2, 3, 4]);
    const qData = new Uint8Array([10, 20]);
    const res = filterAndSampleTranscripts({
      posData,
      qData,
      totalPoints: 2,
      transcriptQualityScoreThreshold: 0,
      maxPointsPerTranscript: 10,
      omeTiffScaleFactor: 1,
    });
    expect(res.transcriptQScores).toBeInstanceOf(Uint8Array);
  });

  it('handles zero survivors', () => {
    const { posData, qData } = makePoints(10); // qualities 0..9
    const res = filterAndSampleTranscripts({
      posData,
      qData,
      totalPoints: 10,
      transcriptQualityScoreThreshold: 100,
      maxPointsPerTranscript: 5,
      omeTiffScaleFactor: 1,
    });
    expect(res.nTotalTranscripts).toBe(0);
    expect(res.nDownsampledTranscripts).toBe(0);
    expect(res.transcriptPositions).toHaveLength(0);
    expect(res.isDownsampled).toBe(false);
  });
});
