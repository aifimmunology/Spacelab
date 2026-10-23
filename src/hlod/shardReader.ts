// Row reads from an uncompressed, sharded zarr v3 array, as coalesced HTTP
// Range requests. zarrita (0.7.4) issues one request per inner chunk and always
// reads the shard index from the end of the shard; this reads each shard's
// index once (from either end, per index_location) and then fetches a run of
// contiguous chunks as one range, so a cell's rows cost one request per shard.
// Only arrays sharded along dim 0, with every other dim in one chunk, are
// supported: that is every array the store's client reads.

export interface ByteRequest {
  url: string;
  offset?: number; // absent with suffixLength = the last N bytes
  length?: number;
  suffixLength?: number;
}

export type FetchRange = (req: ByteRequest, signal?: AbortSignal) => Promise<Uint8Array | null>;

export interface ShardedArrayMeta {
  url: string;
  shape: number[];
  dtype: string;
  itemBytes: number;
  rowBytes: number; // bytes per row (dim 0)
  chunkRows: number;
  shardRows: number;
  chunksPerShard: number;
  indexLocation: 'start' | 'end';
  indexBytes: number;
  separator: string;
}

const ITEM_BYTES: Record<string, number> = {
  float32: 4,
  uint32: 4,
  int32: 4,
  uint64: 8,
  int64: 8,
  float64: 8,
  uint8: 1,
};

const MISSING = 0xffffffffffffffffn;

// Parses the array's zarr.json (or its entry in consolidated metadata).
export const shardedArrayMeta = (url: string, meta: any): ShardedArrayMeta => {
  const sharding = meta.codecs?.[0];
  if (meta.zarr_format !== 3 || sharding?.name !== 'sharding_indexed') {
    throw new Error(`${url}: not a sharded zarr v3 array`);
  }
  const cfg = sharding.configuration;
  const inner: any[] = cfg.codecs ?? [];
  if (inner.length !== 1 || inner[0].name !== 'bytes' || inner[0].configuration?.endian === 'big') {
    throw new Error(`${url}: chunks must be uncompressed little-endian`);
  }
  const itemBytes = ITEM_BYTES[meta.data_type];
  if (!itemBytes) throw new Error(`${url}: unsupported data type ${meta.data_type}`);
  const shape: number[] = meta.shape;
  const shardShape: number[] = meta.chunk_grid.configuration.chunk_shape;
  const chunkShape: number[] = cfg.chunk_shape;
  for (let i = 1; i < shape.length; i++) {
    if (chunkShape[i] !== shape[i] || shardShape[i] !== shape[i]) {
      throw new Error(`${url}: only dim 0 may be chunked`);
    }
  }
  const chunksPerShard = shardShape[0] / chunkShape[0];
  const crc = (cfg.index_codecs ?? []).some((c: any) => c.name === 'crc32c') ? 4 : 0;
  const rowItems = shape.slice(1).reduce((a, b) => a * b, 1);
  return {
    url,
    shape,
    dtype: meta.data_type,
    itemBytes,
    rowBytes: rowItems * itemBytes,
    chunkRows: chunkShape[0],
    shardRows: shardShape[0],
    chunksPerShard,
    indexLocation: cfg.index_location === 'start' ? 'start' : 'end',
    indexBytes: 16 * chunksPerShard + crc,
    separator: meta.chunk_key_encoding?.configuration?.separator ?? '/',
  };
};

export const httpFetchRange: FetchRange = async (req, signal) => {
  const range =
    req.suffixLength !== undefined
      ? `bytes=-${req.suffixLength}`
      : `bytes=${req.offset}-${(req.offset as number) + (req.length as number) - 1}`;
  const res = await fetch(req.url, { headers: { Range: range }, signal });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${req.url}: HTTP ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (res.status === 206) return buf;
  // A server that ignores Range sends the whole object.
  if (req.suffixLength !== undefined) return buf.subarray(buf.length - req.suffixLength);
  return buf.subarray(req.offset as number, (req.offset as number) + (req.length as number));
};

interface ShardIndex {
  offsets: number[];
  nbytes: number[];
}

export class ShardedRowReader {
  private indexCache = new Map<number, Promise<ShardIndex | null>>();

  constructor(
    readonly meta: ShardedArrayMeta,
    private fetchRange: FetchRange = httpFetchRange,
  ) {}

  private shardUrl(shard: number): string {
    const rest = this.meta.shape.slice(1).map(() => '0');
    return `${this.meta.url}/c${this.meta.separator}${[shard, ...rest].join(this.meta.separator)}`;
  }

  private shardIndex(shard: number): Promise<ShardIndex | null> {
    let p = this.indexCache.get(shard);
    if (!p) {
      const { indexBytes, indexLocation, chunksPerShard } = this.meta;
      const url = this.shardUrl(shard);
      p = this.fetchRange(
        indexLocation === 'end'
          ? { url, suffixLength: indexBytes }
          : { url, offset: 0, length: indexBytes },
        // Not the caller's signal: the index is shared by every later read.
        undefined,
      ).then((bytes) => {
        if (!bytes) return null;
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const offsets: number[] = [];
        const nbytes: number[] = [];
        for (let i = 0; i < chunksPerShard; i++) {
          const o = view.getBigUint64(16 * i, true);
          const n = view.getBigUint64(16 * i + 8, true);
          offsets.push(o === MISSING ? -1 : Number(o));
          nbytes.push(n === MISSING ? -1 : Number(n));
        }
        return { offsets, nbytes };
      });
      p.catch(() => this.indexCache.delete(shard));
      this.indexCache.set(shard, p);
    }
    return p;
  }

  // Raw little-endian bytes of rows [start, end). Missing chunks read as zeros.
  async readRows(start: number, end: number, signal?: AbortSignal): Promise<Uint8Array> {
    const { rowBytes, chunkRows, shardRows } = this.meta;
    const out = new Uint8Array(Math.max(0, end - start) * rowBytes);
    if (end <= start) return out;
    const jobs: Promise<void>[] = [];
    for (let shard = Math.floor(start / shardRows); shard * shardRows < end; shard++) {
      const s0 = shard * shardRows;
      const a = Math.max(start, s0) - s0; // rows within the shard
      const b = Math.min(end, s0 + shardRows) - s0;
      jobs.push(
        this.shardIndex(shard).then(async (index) => {
          if (!index) return;
          const url = this.shardUrl(shard);
          const fetches: Promise<void>[] = [];
          let k = Math.floor(a / chunkRows);
          const kLast = Math.floor((b - 1) / chunkRows);
          while (k <= kLast) {
            if (index.offsets[k] < 0) {
              k++;
              continue;
            }
            if (index.nbytes[k] !== chunkRows * rowBytes) {
              throw new Error(`${url}: chunk ${k} is not an uncompressed full chunk`);
            }
            // Extend the run while the next chunk follows this one byte for byte.
            let j = k;
            while (
              j < kLast &&
              index.offsets[j + 1] === index.offsets[j] + index.nbytes[j] &&
              index.nbytes[j + 1] === index.nbytes[j]
            ) {
              j++;
            }
            const r0 = Math.max(a, k * chunkRows);
            const r1 = Math.min(b, (j + 1) * chunkRows);
            const byteStart = index.offsets[k] + (r0 - k * chunkRows) * rowBytes;
            const dest = (s0 + r0 - start) * rowBytes;
            fetches.push(
              this.fetchRange(
                { url, offset: byteStart, length: (r1 - r0) * rowBytes },
                signal,
              ).then((bytes) => {
                if (bytes) out.set(bytes, dest);
              }),
            );
            k = j + 1;
          }
          await Promise.all(fetches);
        }),
      );
    }
    await Promise.all(jobs);
    return out;
  }
}
