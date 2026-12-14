"""Synthetic transcripts for the 1m-cells mock store: 10,001 genes on its 1M cells.

    uv run --project py --extra hlod python tests/fixtures/generate_1m_cells_transcripts.py \
        <store>.zarr [--seed 0]

Replaces points/transcripts/points.parquet (x, y, feature_name, qv, cell_id,
transcript_id). Run `spacelab prep <its directory>` (or `spacelab hlod build`) afterwards to
rebuild points.zarr.

Gene names say how big a gene is:
  LARGE_<n>M_<i>   > 1M transcripts (a handful, up to 10M)
  MID_<n>k_<i>     100k-600k
  GENE<nnnnn>      the rest, a few hundred to ~5k, log-uniform
"""

import argparse
import os

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

LARGE = [1_100_000, 1_600_000, 2_500_000, 4_000_000]
# Added later, from their own random stream (seed + 1), so the genes above come
# out exactly as they did before these existed.
EXTRA_LARGE = [10_000_000]
MID = [100_000, 180_000, 250_000, 400_000, 600_000]
N_GENES = 10_000
SMALL_RANGE = (300, 5_000)
VERTS_PER_CELL = 13


def gene_table(rng):
    names, counts = [], []
    for i, n in enumerate(LARGE, 1):
        names.append(f"LARGE_{n / 1e6:g}M_{i}")
        counts.append(n)
    for i, n in enumerate(MID, 1):
        names.append(f"MID_{n // 1000}k_{i}")
        counts.append(n)
    n_small = N_GENES - len(names)
    lo, hi = np.log(SMALL_RANGE[0]), np.log(SMALL_RANGE[1])
    small = np.exp(rng.uniform(lo, hi, n_small)).astype(np.int64)
    names += [f"GENE{i:05d}" for i in range(1, n_small + 1)]
    counts += small.tolist()
    return names, np.asarray(counts, dtype=np.int64)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("store")
    ap.add_argument("--seed", type=int, default=0)
    args = ap.parse_args()
    rng = np.random.default_rng(args.seed)

    cells_dir = os.path.join(args.store, "shapes", "cell_boundaries")
    verts = np.fromfile(os.path.join(cells_dir, "alt-cells", "polygon_vertices", "0"), "<f4")
    verts = verts.reshape(-1, VERTS_PER_CELL, 2)
    centroids = verts.mean(axis=1)
    radius = np.sqrt(((verts - centroids[:, None]) ** 2).sum(-1)).mean(axis=1)
    cell_ids = pq.read_table(os.path.join(cells_dir, "shapes.parquet"), columns=["cell_id"])
    cell_ids = cell_ids.column("cell_id").combine_chunks()
    n_cells = len(centroids)
    if len(cell_ids) != n_cells:
        raise SystemExit(f"{len(cell_ids)} cell ids but {n_cells} polygons")
    lo, hi = centroids.min(0), centroids.max(0)

    # Cells bucketed on a grid, so a point maps to a random cell in its bucket.
    bins = 512
    cell_bin = np.clip(((centroids - lo) / (hi - lo) * bins).astype(np.int64), 0, bins - 1)
    flat = cell_bin[:, 1] * bins + cell_bin[:, 0]
    order = np.argsort(flat, kind="stable")
    bin_start = np.searchsorted(flat[order], np.arange(bins * bins + 1))

    def grid_lookup(pts, rng):
        b = np.clip(((pts - lo) / (hi - lo) * bins).astype(np.int64), 0, bins - 1)
        f = b[:, 1] * bins + b[:, 0]
        s, e = bin_start[f], bin_start[f + 1]
        out = rng.integers(0, n_cells, len(pts))
        # Blob points off the tissue go to a random cell; clamping them would pile
        # them onto the edge cells.
        has = (e > s) & ((pts >= lo) & (pts <= hi)).all(axis=1)
        out[has] = order[s[has] + (rng.random(has.sum()) * (e[has] - s[has])).astype(np.int64)]
        return out

    def scatter(counts, rng):
        """(cell, x, y, qv) for genes of these sizes, in gene order."""
        total = int(counts.sum())
        # Each gene: 60% of transcripts in a gene-specific blob of cells, 40% anywhere,
        # so genes look different from one another on screen.
        cell = np.empty(total, np.int64)
        start = 0
        for n in counts:
            n_blob = int(n * 0.6)
            center = rng.uniform(lo, hi)
            spread = rng.uniform(0.05, 0.25) * (hi - lo).max()
            cell[start:start + n_blob] = grid_lookup(rng.normal(center, spread, (n_blob, 2)), rng)
            cell[start + n_blob:start + n] = rng.integers(0, n_cells, n - n_blob)
            start += n
        # Scatter within the cell: uniform in a disk of the cell's mean radius.
        r = radius[cell] * np.sqrt(rng.random(total))
        theta = rng.random(total) * 2 * np.pi
        x = (centroids[cell, 0] + r * np.cos(theta)).astype(np.float32)
        y = (centroids[cell, 1] + r * np.sin(theta)).astype(np.float32)
        qv = rng.uniform(20, 40, total).astype(np.float32)
        return cell, x, y, qv

    names, counts = gene_table(rng)
    base = scatter(counts, rng)
    extra_names = [f"LARGE_{n / 1e6:g}M_{len(LARGE) + i}" for i, n in enumerate(EXTRA_LARGE, 1)]
    extra_counts = np.asarray(EXTRA_LARGE, dtype=np.int64)
    extra = scatter(extra_counts, np.random.default_rng(args.seed + 1))
    names += extra_names
    counts = np.concatenate([counts, extra_counts])
    cell, x, y, qv = (np.concatenate([a, b]) for a, b in zip(base, extra))
    total = int(counts.sum())
    print(f"{len(names)} genes, {total:,} transcripts over {n_cells:,} cells")
    gene_codes = np.repeat(np.arange(len(names), dtype=np.int16), counts)

    table = pa.table({
        "x": x,
        "y": y,
        "feature_name": pa.DictionaryArray.from_arrays(
            pa.array(gene_codes), pa.array(names, pa.string())),
        "qv": qv,
        "cell_id": cell_ids.take(pa.array(cell)),
        "transcript_id": pa.array(np.arange(total, dtype=np.uint64)),
    })
    out_dir = os.path.join(args.store, "points", "transcripts", "points.parquet")
    for f in os.listdir(out_dir):
        os.remove(os.path.join(out_dir, f))
    pq.write_table(table, os.path.join(out_dir, "part.0.parquet"), row_group_size=1 << 20)
    print(f"wrote {out_dir}/part.0.parquet")
    print("large genes:", ", ".join(names[:len(LARGE) + len(MID)] + extra_names))


if __name__ == "__main__":
    main()
