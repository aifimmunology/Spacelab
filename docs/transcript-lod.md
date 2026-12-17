# Transcript LOD store (points.zarr)

`spacelab prep` rewrites a `points.parquet` in a SpatialData zarr to `points.zarr` as a
**Hilbert additive level-of-detail (LOD) store**. This is a spatially-indexed multiscale array
which allows Spacelab to handle billions of points with relatively low render burder or overplotting. 
The data structure is similar to a quadtree. 

Every transcript position is stored once, sorted by `(gene, level, h)`. For each gene:

- Level *d* is a separate random subset of transcripts. Levels `0..d` contain every transcript for a gene,
  stored once. Each transcript is assigned to a level based on a [hash](https://github.com/aifimmunology/Spacelab/blob/main/py/src/spacelab/hlod/hashing.py)
  of the transcript ID. The transcripts in each level approximately have the same distribution, and points in a spatial region
  can be added from each level to obtain the full gene view. 
- *h* is the Hilbert index of a transcript on a 2^16 × 2^16 grid. Within a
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

`prep` builds `points.zarr` as described above. You can also build, check, or inspect one yourself:

```bash
spacelab hlod build --input points.parquet --output points.zarr \
  --gene-col feature_name --x-col x --y-col y --id-col transcript_id --columns qv,cell_id
spacelab hlod verify points.zarr      # exits non-zero if any check fails
```

`--P`, `--g`, `--chunk`, `--shard` and `--index-location` are saved as attributes in the zarr and read by the app.

## Reading it in Python

The store uses Zarr v3 and can be interacted with using standard operations like `zarr.open("points.zarr")["coords"][:]` to get an array
of coordinates for all transcripts. The `spacelab.hlod` reader adds fast lookups based on the sort order:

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

- **Point budget** is the maximum number of points drawn in a given view. This budget is be shared evenly between all selected genes.
   Every gene's level 0 has the same number of points, so when zoomed out a common gene looks
  about as dense as a rare one.
- **Scale density by abundance** scales each gene to match the true fractions, within the budget.
  This means a gene with 10 times the transcripts looks 10 times as dense.  
  Rare genes can look sparse and hard to find when zoomed out. 
  See [Scale density by abundance](using-the-app.md#scale-density-by-abundance) for
  screenshots.
- Add `?hlod=off` to the app URL to ignore the store and use the slower parquet reader instead. 
