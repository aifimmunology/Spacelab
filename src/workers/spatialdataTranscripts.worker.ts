// Transcript points for a SpatialData store. The points parquet is one table
// of every detection in arbitrary row order — not partitioned by gene like the
// allen format's transcripts/positions/<gene> — so loading any gene means
// scanning the pruned x/y/feature/qv columns of every part. Scans are batched
// (genes requested while one runs share the next pass) and each gene's full
// point set is cached until it is deselected, so changing the quality
// threshold or point cap re-samples from memory instead of re-scanning.
// Sampling itself is filterAndSampleTranscripts, unchanged from the allen path.
//
// Protocol
//   INIT    { rootUrl, uuid, elements }
//   LOAD    { generation, transcriptSelection, transcriptQualityScoreThreshold, maxPointsPerTranscript }
//           -> SUCCESS { generation, payload: TranscriptsData }   (payload as transcripts.worker's)
//   DENSITY { requestId, gene, gridSize, capMax, targetMax }
//           -> DENSITY_DONE { requestId, gene, polygons, counts }
//   PRUNE   { keep: string[] }   drop cached genes not in `keep`
//   GENES   -> GENES_DONE { names }   gene list from the points themselves
//   any failure -> ERROR { payload, requestId? }

import { filterAndSampleTranscripts } from './transcriptsProcessing';
import { blendedHeatmapFromCounts, binPoints, densityGrid } from '../spatialdata/densityGrid';
import { type OpenParquet, columnNames, openParquet, readRowGroups } from '../spatialdata/parquet';
import {
  elementToWorld,
  nodeAttrs,
  omeAttrs,
  openSpatialDataStore,
  pickElement,
  resolveParquetFiles,
} from '../spatialdata/store';
import { type Affine2D, unitScale } from '../spatialdata/transforms';

const ctx: Worker = self as any;

interface Source {
  parts: OpenParquet[];
  x: string;
  y: string;
  feature: string;
  qv: string | null; // Xenium's per-transcript Phred score; absent = no filtering
  isGene: string | null;
  affine: Affine2D;
  pxPerUnit: number;
  imageShape: [number, number];
}

// A gene's every point, world space. q is floor(qv): for the integer
// thresholds the UI offers, floor(q) >= t exactly when q >= t.
interface RawPoints {
  positions: Float32Array;
  q: Uint8Array;
  n: number;
}

let source: Promise<Source> | null = null;

const initSource = async (data: any): Promise<Source> => {
  const { rootUrl, uuid, elements } = data;
  const store = await openSpatialDataStore(rootUrl, uuid, elements);
  const points = pickElement(store, 'points', elements?.points);
  const image = pickElement(store, 'images', elements?.image);
  if (!points || !image) throw new Error('No points element in this SpatialData store');

  const attrs = await nodeAttrs(store, `points/${points}`);
  const files = await resolveParquetFiles(`${store.url}/points/${points}/points.parquet`);
  if (files.length === 0) throw new Error(`points/${points} has no parquet data`);
  const parts = await Promise.all(files.map(openParquet));
  const cols = new Set(columnNames(parts[0].metadata));
  const feature = attrs.spatialdata_attrs?.feature_key;
  if (!feature || !cols.has(feature)) throw new Error(`points/${points} has no feature column`);

  const affine = await elementToWorld(store, image, `points/${points}`);
  // Level-0 [.., height, width], which sizes the "Paired" density grid.
  const level0 = omeAttrs(await nodeAttrs(store, `images/${image}`)).multiscales?.[0]?.datasets?.[0]
    ?.path;
  const level0Path = `images/${image}/${level0}`;
  await nodeAttrs(store, level0Path);
  const shape = store.nodes.get(level0Path)?.shape ?? [];
  if (shape.length < 2) throw new Error(`Can't read the size of image '${image}'`);
  const imageShape: [number, number] = [shape[shape.length - 2], shape[shape.length - 1]];
  return {
    parts,
    x: 'x',
    y: 'y',
    feature,
    qv: cols.has('qv') ? 'qv' : null,
    isGene: cols.has('is_gene') ? 'is_gene' : null,
    affine,
    pxPerUnit: unitScale(affine),
    imageShape,
  };
};

class Growable {
  pos = new Float32Array(1024);
  q = new Uint8Array(512);
  n = 0;
  push(x: number, y: number, q: number) {
    if (this.n === this.q.length) {
      const pos = new Float32Array(this.pos.length * 2);
      pos.set(this.pos);
      this.pos = pos;
      const qq = new Uint8Array(this.q.length * 2);
      qq.set(this.q);
      this.q = qq;
    }
    this.pos[this.n * 2] = x;
    this.pos[this.n * 2 + 1] = y;
    this.q[this.n] = q;
    this.n++;
  }
  done(): RawPoints {
    return { positions: this.pos.slice(0, this.n * 2), q: this.q.slice(0, this.n), n: this.n };
  }
}

const clampQ = (v: number) => (v >= 255 ? 255 : v > 0 ? Math.floor(v) : 0);

// One pass over every part, keeping the rows of the requested genes.
const scan = async (src: Source, genes: string[]): Promise<Map<string, RawPoints>> => {
  const slotOf = new Map(genes.map((g, i) => [g, i]));
  const bufs = genes.map(() => new Growable());
  const { a, b, c, d, tx, ty } = src.affine;
  const columns = [src.x, src.y, src.feature, ...(src.qv ? [src.qv] : [])];

  // Two parts in flight overlaps one's download with the other's decode.
  let next = 0;
  const lane = async () => {
    while (next < src.parts.length) {
      const pq = src.parts[next++];
      await readRowGroups(pq, columns, (cols) => {
        const xs = cols[src.x];
        const ys = cols[src.y];
        const fs = cols[src.feature];
        const qs = src.qv ? cols[src.qv] : null;
        for (let i = 0; i < fs.length; i++) {
          const slot = slotOf.get(fs[i]);
          if (slot === undefined) continue;
          const x = xs[i];
          const y = ys[i];
          bufs[slot].push(a * x + b * y + tx, c * x + d * y + ty, qs ? clampQ(qs[i]) : 255);
        }
      });
    }
  };
  await Promise.all([lane(), lane()]);
  return new Map(genes.map((g, i) => [g, bufs[i].done()]));
};

// gene -> its points, in flight or loaded. Callers hold the promise, so a PRUNE
// arriving mid-scan can't pull the result out from under a pending LOAD.
const cache = new Map<string, Promise<RawPoints>>();
let queue = new Map<string, { resolve: (p: RawPoints) => void; reject: (e: unknown) => void }>();
let pumping = false;

const pump = async () => {
  if (pumping) return;
  pumping = true;
  try {
    while (queue.size > 0) {
      // Awaiting first lets the rest of the LOAD that started this pump enqueue
      // its genes, so they share one pass instead of the first gene getting its own.
      const src = await source!;
      const batch = queue;
      queue = new Map();
      try {
        const results = await scan(src, [...batch.keys()]);
        for (const [gene, waiter] of batch) waiter.resolve(results.get(gene)!);
      } catch (err) {
        batch.forEach((waiter, gene) => {
          cache.delete(gene);
          waiter.reject(err);
        });
      }
    }
  } finally {
    pumping = false;
  }
};

const pointsFor = (gene: string): Promise<RawPoints> => {
  let p = cache.get(gene);
  if (!p) {
    p = new Promise<RawPoints>((resolve, reject) => queue.set(gene, { resolve, reject }));
    cache.set(gene, p);
    pump();
  }
  return p;
};

const listGenes = async (src: Source): Promise<string[]> => {
  const names = new Set<string>();
  const columns = [src.feature, ...(src.isGene ? [src.isGene] : [])];
  for (const pq of src.parts) {
    await readRowGroups(pq, columns, (cols) => {
      const fs = cols[src.feature];
      const isGene = src.isGene ? cols[src.isGene] : null;
      for (let i = 0; i < fs.length; i++) if (!isGene || isGene[i]) names.add(String(fs[i]));
    });
  }
  return [...names].sort();
};

ctx.onmessage = async (e: MessageEvent) => {
  const msg = e.data || {};
  try {
    if (msg.type === 'INIT') {
      source = initSource(msg);
      source.catch(() => {}); // surfaced by the first request that awaits it
      return;
    }
    if (!source) return;

    if (msg.type === 'PRUNE') {
      const keep = new Set<string>(msg.keep);
      for (const gene of cache.keys()) if (!keep.has(gene)) cache.delete(gene);
      return;
    }

    if (msg.type === 'GENES') {
      ctx.postMessage({ type: 'GENES_DONE', names: await listGenes(await source) });
      return;
    }

    if (msg.type === 'LOAD') {
      const { transcriptSelection, transcriptQualityScoreThreshold, maxPointsPerTranscript } = msg;
      await source;
      const loaded = await Promise.all(
        transcriptSelection.map((sel: { label: string }) => pointsFor(sel.label)),
      );
      const out: Record<string, unknown> = {};
      const transferList: ArrayBuffer[] = [];
      transcriptSelection.forEach((sel: { label: string; value: number }, i: number) => {
        const raw = loaded[i];
        const sampled = filterAndSampleTranscripts({
          posData: raw.positions,
          qData: raw.q,
          totalPoints: raw.n,
          transcriptQualityScoreThreshold,
          maxPointsPerTranscript,
          omeTiffScaleFactor: 1, // positions were moved into world space during the scan
        });
        transferList.push(
          sampled.transcriptPositions.buffer as ArrayBuffer,
          sampled.transcriptQScores.buffer as ArrayBuffer,
        );
        out[sel.label] = {
          transcriptPositions: sampled.transcriptPositions,
          transcriptQScores: sampled.transcriptQScores,
          transcriptIndex: sel.value,
          nTotalTranscripts: sampled.nTotalTranscripts,
          nDownsampledTranscripts: sampled.nDownsampledTranscripts,
          isDownsampled: sampled.isDownsampled,
        };
      });
      ctx.postMessage(
        { type: 'SUCCESS', generation: msg.generation, payload: out },
        { transfer: transferList },
      );
      return;
    }

    if (msg.type === 'DENSITY') {
      const src = await source;
      const raw = await pointsFor(msg.gene);
      const [height, width] = src.imageShape;
      const grid = densityGrid(width, height, msg.gridSize, src.pxPerUnit);
      const { polygons, counts } = blendedHeatmapFromCounts(
        binPoints(raw.positions, grid),
        grid,
        msg.capMax,
        msg.targetMax,
      );
      ctx.postMessage(
        { type: 'DENSITY_DONE', requestId: msg.requestId, gene: msg.gene, polygons, counts },
        [polygons.buffer, counts.buffer],
      );
    }
  } catch (err) {
    console.error(err);
    ctx.postMessage({
      type: 'ERROR',
      requestId: msg.requestId,
      generation: msg.generation,
      payload: err instanceof Error ? err.message : 'Failed to load transcript positions',
    });
  }
};
