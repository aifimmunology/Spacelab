# Transcript LOD store (points.zarr)

`spacelab prep` writes a SpatialData store's transcripts to
`points/<name>/points.zarr` as a **Hilbert additive-LOD store**. The app reads it by
viewport instead of loading whole genes: picking a gene costs one small index read
plus one read of its coarsest level, and zooming or panning fetches only the cells
under the view.

Every transcript is stored once, sorted by `(gene, level, h)`:

- **level d** is a disjoint random subset of a gene's transcripts. Levels `0..d`
  together are a uniform random sample of fraction `F[d] = min(1, P·4^d / N_gene)`
  (`P` = 10,000 by default), so level 0 is the same unbiased subsample whatever the
  zoom.
- **h** is the transcript's Hilbert index on a 2^16 × 2^16 grid over the square
  extent. Within a level, every quadtree cell at depth `d + g` is one contiguous
  run of rows, so the region under the view is a handful of byte ranges.

## Layout

```
points.zarr/
  zarr.json                 attrs (format "hilbert-lod-points", K, g, P, Dmax, extent, genes, ...)
                            and consolidated metadata for every array
  coords/                   float32 (N, 2) [x, y] in the points' units; uncompressed, sharded
  qv/, cell_id/             co-sorted extras (zstd); cell_id holds codes into cell_id_categories/
  original_index/           uint64 (N,) row in the source parquet
  index/gene_offsets/       uint64 (G + 1,) first row of each gene
  index/level_offsets/      uint64 (G, Dmax + 2) first row of each level of each gene
  index/cell_index/         uint32 (G, S) per-gene cell table: one block of 4^(d+g) + 1 row
                            offsets per level, relative to the gene's first row
```

The format is defined by `py/src/spacelab/hlod/build.py`; the browser reader lives in
`src/hlod/`.

## Command line

`prep` builds the store for you. To build, check or inspect one by hand (needs the
`hlod` extra: `pip install 'spacelab[hlod]'`, or let `uv` supply it):

```bash
spacelab hlod build --input points.parquet --output points.zarr \
  --gene-col feature_name --x-col x --y-col y --id-col transcript_id --columns qv,cell_id
spacelab hlod verify points.zarr      # exits non-zero if any check fails
```

`--P`, `--g`, `--chunk`, `--shard` and `--index-location` are tunable; their values
are recorded in the store's attributes, so the app never assumes them.

## Reading it in Python

The store is plain Zarr v3, so `zarr.open("points.zarr")["coords"][:]` works. The
`spacelab.hlod` reader adds the lookups the sort order makes cheap:

```python
from spacelab import hlod

store = hlod.open("points.zarr")
g = store.gene("CD3E")
g.coords()                         # every CD3E transcript, (N, 2) float32
g.coords(levels=1)                 # uniform random subsample of fraction F[1]
g.table(columns=["qv", "cell_id"])
g.roi(1000, 1000, 1500, 1400)      # transcripts in a box, without reading the whole gene
store.roi(1000, 1000, 1500, 1400)  # every gene, with a gene column
```

## In the app

- The **Point budget** setting is the point budget for the view, shared by
  the selected genes. By default each gene gets an equal share and the app draws the
  deepest levels whose in-view rows fit it. Every gene's level 0 holds the same number
  of points, so from far out a common gene looks about as dense as a rare one.
- **Scale density by abundance** (off by default) shares the budget by each gene's
  transcripts in view instead: every gene draws the same fraction of its transcripts,
  so a gene with 10x the transcripts looks 10x as dense. A gene whose share is
  smaller than its level 0 is thinned on the GPU. Rare genes can get sparse when
  zoomed out, which is why it is off by default. See [Scale density by
  abundance](using-the-app.md#scale-density-by-abundance) for screenshots.
- The Q-score threshold isn't available for these stores. Points are drawn from the
  stored levels as they are.
- Paired reads every point of both genes on a grid over the store's extent.
- Add `?hlod=off` to the app URL to ignore the store and fall back to the slower
  parquet reader, for comparison.

## Implementation notes

Results of the plan's step-1 spike, recorded October 2026:

- **zarrita (0.7.4) and sharded reads.** zarrita fetches each inner chunk with its
  own Range request (no coalescing), and always reads the shard index from the
  *end* of the shard, ignoring `index_location`. The app therefore uses its own
  reader (`src/hlod/shardReader.ts`). It reads each shard's index once, then fetches
  a run of contiguous chunks as one Range request. Stores default to
  `index_location = "end"`, which a suffix range (`bytes=-N`) fetches without
  knowing the object size, and which keeps them readable by stock zarrita;
  `"start"` is still supported.
- **zarr-python 3.** `create_array(..., shards={"shape": ..., "index_location": ...},
  compressors=None, config={"write_empty_chunks": True})` writes the layout directly.
  Empty chunks are kept so uncompressed byte offsets stay contiguous. Writes go one
  whole shard at a time, from memory-mapped staging files.
- **deck.gl 9.1.** `ScatterplotLayer` takes `data: {length, attributes: {getPosition:
  {value, size: 2}}}`, and uploads a Float32Array to its fp64 position attribute
  as-is (low part zero, no copy). A new `data` object re-uploads, so the app keeps
  one object per level buffer. The element-to-image transform is applied by
  `modelMatrix`, not per point.
- **Strings.** Fixed-width byte strings are an unstable zarr v3 data type, so string
  columns are stored dictionary-encoded: `uint32` codes plus a `<column>_categories`
  string array.

Measured on a Xenium lung section (12.2M transcripts, 541 features, largest gene
646k), in the production Docker build:

| Step | Requests | Bytes |
| --- | --- | --- |
| Pick a gene (P = 200k, whole gene fits the budget) | 10 including store open | 5.2 MB |
| Pick a second gene | 3 | 3.1 MB |
| Pick a gene from cold (P = 20k, budget 100k) | 4 | 630 KB |
| Zoom in about 8× | 1 | 811 KB |
| Pan about one view width | 2 | 34 KB |
| Pan back and zoom out | 0 | 0 |

The parquet reader scans all 357 MB of the points table for any gene. The store
itself is 150 MB.
