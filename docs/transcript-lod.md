# Transcript LOD store (points.zarr)

`spacelab prep` writes a SpatialData store's transcripts to `points/<name>/points.zarr` as a
**Hilbert additive level-of-detail (LOD) store**. The app reads it by view instead of loading
whole genes. Picking a gene takes one small index read plus one read of its coarsest level, and
zooming or panning only fetches the parts of the tissue in view.

Every transcript is stored once, sorted by `(gene, level, h)`:

- **level d** is a separate random subset of a gene's transcripts. Levels `0..d` together are a
  uniform random sample of fraction `F[d] = min(1, P·4^d / N_gene)` (`P` is 10,000 by default).
  This means level 0 is the same unbiased sample at every zoom level.
- **h** is the transcript's Hilbert index on a 2^16 × 2^16 grid over the square extent. Within a
  level, every quadtree cell at depth `d + g` is one continuous run of rows, so the part of the
  tissue in view is only a few byte ranges.

## Layout

```
points.zarr/
  zarr.json                 attrs (format "hilbert-lod-points", K, g, P, Dmax, extent, genes, ...)
                            and consolidated metadata for every array
  coords/                   float32 (N, 2) [x, y] in the points' units; uncompressed, sharded
  qv/, cell_id/             extra columns in the same order (zstd); cell_id holds codes into cell_id_categories/
  original_index/           uint64 (N,) row in the source parquet
  index/gene_offsets/       uint64 (G + 1,) first row of each gene
  index/level_offsets/      uint64 (G, Dmax + 2) first row of each level of each gene
  index/cell_index/         uint32 (G, S) per-gene cell table: one block of 4^(d+g) + 1 row
                            offsets per level, relative to the gene's first row
```

The format is defined in `py/src/spacelab/hlod/build.py`. The browser reader is in `src/hlod/`.

## Command line

`prep` builds the store for you. To build, check or inspect one yourself, you need the `hlod`
extra (`pip install 'spacelab[hlod]'`, or let `uv` install it):

```bash
spacelab hlod build --input points.parquet --output points.zarr \
  --gene-col feature_name --x-col x --y-col y --id-col transcript_id --columns qv,cell_id
spacelab hlod verify points.zarr      # exits non-zero if any check fails
```

You can change `--P`, `--g`, `--chunk`, `--shard` and `--index-location`. Their values are saved
in the store's attributes, so the app reads them instead of assuming defaults.

## Reading it in Python

The store is plain Zarr v3, so `zarr.open("points.zarr")["coords"][:]` works. The
`spacelab.hlod` reader adds fast lookups based on the sort order:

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

- **Point budget** is the number of points drawn in view, shared by the selected genes. By
  default each gene gets an equal share, and the app draws the most detailed levels that fit.
  Every gene's level 0 has the same number of points, so when zoomed out a common gene looks
  about as dense as a rare one.
- **Scale density by abundance** (off by default) shares the budget by how many transcripts each
  gene has in view. Every gene then draws the same fraction of its transcripts, so a gene with 10
  times the transcripts looks 10 times as dense. If a gene's share is smaller than its level 0,
  the GPU thins it out. Rare genes can look sparse when zoomed out, which is why this is off by
  default. See [Scale density by abundance](using-the-app.md#scale-density-by-abundance) for
  screenshots.
- The quality score (Q-score) cutoff isn't available for these stores. Points are drawn from the
  stored levels as they are.
- Paired reads every point of both genes onto a grid over the store's extent.
- Add `?hlod=off` to the app URL to ignore the store and use the slower parquet reader instead,
  for comparison.

## Implementation notes

Findings from early testing, October 2026:

- **zarrita (0.7.4) and sharded reads.** zarrita fetches each inner chunk with its own Range
  request instead of combining them, and always reads the shard index from the *end* of the
  shard, ignoring `index_location`. So the app uses its own reader (`src/hlod/shardReader.ts`).
  It reads each shard's index once, then fetches a run of neighboring chunks with one Range
  request. Stores use `index_location = "end"` by default. A suffix range (`bytes=-N`) can fetch
  it without knowing the file size, and stock zarrita can still read these stores. `"start"` is
  also supported.
- **zarr-python 3.** `create_array(..., shards={"shape": ..., "index_location": ...},
  compressors=None, config={"write_empty_chunks": True})` writes the layout directly. Empty
  chunks are kept so the uncompressed byte offsets stay continuous. Writes are done one whole
  shard at a time, from memory-mapped temporary files.
- **deck.gl 9.1.** `ScatterplotLayer` accepts `data: {length, attributes: {getPosition: {value,
  size: 2}}}`, and uploads a Float32Array to its fp64 position attribute without copying it (the
  low part is zero). A new `data` object is uploaded again, so the app keeps one object per level
  buffer. The transform from data coordinates to image coordinates is applied with
  `modelMatrix`, not per point.
- **Strings.** Fixed-width byte strings are not a stable zarr v3 data type, so text columns are
  stored as `uint32` codes plus a `<column>_categories` string array.

Measured on a Xenium lung section (12.2M transcripts, 541 genes, largest gene 646k transcripts)
in the production Docker build:

| Step | Requests | Bytes |
| --- | --- | --- |
| Pick a gene (P = 200k, whole gene fits the budget) | 10, including opening the store | 5.2 MB |
| Pick a second gene | 3 | 3.1 MB |
| Pick a gene from a cold start (P = 20k, budget 100k) | 4 | 630 KB |
| Zoom in about 8× | 1 | 811 KB |
| Pan about one view width | 2 | 34 KB |
| Pan back and zoom out | 0 | 0 |

For comparison, the parquet reader scans all 357 MB of the points table for any gene. The store
itself is 150 MB.
