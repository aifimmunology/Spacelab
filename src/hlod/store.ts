// Opens a Hilbert LOD store over HTTP: the root zarr.json (consolidated, so it
// carries every array's metadata) and the two small offset tables at open, one
// gene's cell_index row per gene opened, then coords rows on demand.

import { blockOffsets } from './cells';
import { type FetchRange, ShardedRowReader, httpFetchRange, shardedArrayMeta } from './shardReader';
import type { Extent, GeneIndex, HlodAttrs } from './types';

export const HLOD_FORMAT = 'hilbert-lod-points';

const asNumbers = (bytes: Uint8Array, dtype: string): number[] => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: number[] = [];
  if (dtype === 'uint64') {
    for (let i = 0; i + 8 <= bytes.byteLength; i += 8) out.push(Number(view.getBigUint64(i, true)));
  } else if (dtype === 'uint32') {
    for (let i = 0; i + 4 <= bytes.byteLength; i += 4) out.push(view.getUint32(i, true));
  } else {
    throw new Error(`unexpected index dtype ${dtype}`);
  }
  return out;
};

const fetchJson = async (url: string): Promise<any | null> => {
  const res = await fetch(url);
  if (!res.ok) return null;
  try {
    return await res.json();
  } catch {
    return null; // the SPA fallback HTML for a missing file
  }
};

// The store's attrs when `url` is a Hilbert LOD store, else null.
export const probeHlodStore = async (url: string): Promise<any | null> => {
  const root = await fetchJson(`${url}/zarr.json`);
  return root?.attributes?.format === HLOD_FORMAT ? root : null;
};

export class HlodStore {
  readonly genes: string[];
  readonly extent: Extent;
  readonly K: number;
  readonly g: number;
  readonly P: number;
  readonly Dmax: number;
  readonly B: number[];
  private coords: ShardedRowReader;
  private cellIndex: ShardedRowReader;

  private constructor(
    readonly url: string,
    readonly attrs: HlodAttrs,
    readonly geneOffsets: number[],
    readonly levelOffsets: number[][],
    arrays: Record<string, any>,
    fetchRange: FetchRange,
  ) {
    this.genes = attrs.genes;
    this.extent = attrs.extent;
    this.K = attrs.K;
    this.g = attrs.g;
    this.P = attrs.P;
    this.Dmax = attrs.Dmax;
    this.B = blockOffsets(attrs.g, attrs.Dmax);
    this.coords = new ShardedRowReader(
      shardedArrayMeta(`${url}/coords`, arrays.coords),
      fetchRange,
    );
    this.cellIndex = new ShardedRowReader(
      shardedArrayMeta(`${url}/index/cell_index`, arrays['index/cell_index']),
      fetchRange,
    );
  }

  static async open(
    url: string,
    root?: any,
    fetchRange: FetchRange = httpFetchRange,
  ): Promise<HlodStore> {
    const rootMeta = root ?? (await fetchJson(`${url}/zarr.json`));
    const attrs = rootMeta?.attributes as HlodAttrs | undefined;
    if (attrs?.format !== HLOD_FORMAT) throw new Error(`${url} is not a ${HLOD_FORMAT} store`);
    if (attrs.format_version !== 1) {
      throw new Error(`${url}: unsupported format_version ${attrs.format_version}`);
    }
    const names = ['coords', 'index/gene_offsets', 'index/level_offsets', 'index/cell_index'];
    const consolidated = rootMeta.consolidated_metadata?.metadata ?? {};
    const arrays: Record<string, any> = {};
    await Promise.all(
      names.map(async (n) => {
        arrays[n] = consolidated[n] ?? (await fetchJson(`${url}/${n}/zarr.json`));
        if (!arrays[n]) throw new Error(`${url}/${n} is missing`);
      }),
    );
    const readAll = async (name: string) => {
      const meta = shardedArrayMeta(`${url}/${name}`, arrays[name]);
      const bytes = await new ShardedRowReader(meta, fetchRange).readRows(0, meta.shape[0]);
      return { values: asNumbers(bytes, meta.dtype), shape: meta.shape };
    };
    const [go, lo] = await Promise.all([
      readAll('index/gene_offsets'),
      readAll('index/level_offsets'),
    ]);
    const width = lo.shape[1];
    const levelOffsets: number[][] = [];
    for (let i = 0; i < lo.shape[0]; i++) {
      levelOffsets.push(lo.values.slice(i * width, (i + 1) * width));
    }
    return new HlodStore(url, attrs, go.values, levelOffsets, arrays, fetchRange);
  }

  geneRows(gene: number): [number, number] {
    return [this.geneOffsets[gene], this.geneOffsets[gene + 1]];
  }

  async geneIndex(gene: number, signal?: AbortSignal): Promise<GeneIndex> {
    const bytes = await this.cellIndex.readRows(gene, gene + 1, signal);
    const row = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    const [start, end] = this.geneRows(gene);
    const levels = this.levelOffsets[gene];
    const B = this.B;
    const { g, Dmax } = this;
    return {
      gene,
      start,
      end,
      g,
      Dmax,
      levelStart: (d) => levels[d],
      levelEnd: (d) => levels[d + 1],
      cellRange: (d, c) => [start + row[B[d] + c], start + row[B[d] + c + 1]],
      cellCount: (d, c) => row[B[d] + c + 1] - row[B[d] + c],
    };
  }

  // [x, y, x, y, ...] for rows [start, end): deck.gl's binary position layout.
  async readCoords(start: number, end: number, signal?: AbortSignal): Promise<Float32Array> {
    const bytes = await this.coords.readRows(start, end, signal);
    return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  }
}
