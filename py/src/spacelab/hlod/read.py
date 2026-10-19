"""Analysis-side reader. The store is plain Zarr (zarr.open(path)["coords"][:]
works); this adds the gene, level and region lookups the sort order makes cheap.

    store = hlod.open("points.zarr")      # local path, s3://, https://
    g = store.gene("CD3E")
    g.coords()                            # (N_g, 2) float32, one contiguous slice
    g.coords(levels=2)                    # levels 0..2: a uniform subsample of fraction F[2]
    g.table(columns=["cell_id", "qv"])    # pyarrow Table, co-sorted
    g.roi(xmin, ymin, xmax, ymax)         # every transcript of the gene in the box
    store.roi(xmin, ymin, xmax, ymax)     # across genes, with a gene column
"""

from collections.abc import Sequence
from functools import cached_property

import numpy as np
import pyarrow as pa
import zarr

from .build import FORMAT
from .cells import DEFAULT_MAX_GAP_ROWS, Extent, block_offsets, cells_in_box, coalesce, ranges_for


def open(path: str, storage_options: dict | None = None) -> "Store":  # noqa: A001
    return Store(path, storage_options)


class Store:
    def __init__(self, path: str, storage_options: dict | None = None):
        self.root = zarr.open_group(path, mode="r", storage_options=storage_options)
        self.attrs = dict(self.root.attrs)
        if self.attrs.get("format") != FORMAT:
            raise ValueError(f"{path} is not a {FORMAT} store")
        self.genes: list[str] = list(self.attrs["genes"])
        self.columns: list[str] = list(self.attrs.get("columns", []))
        self.categories: dict[str, str] = dict(self.attrs.get("categories", {}))
        self.extent = Extent.from_attrs(self.attrs)
        self.K, self.g, self.P, self.Dmax = (int(self.attrs[k]) for k in ("K", "g", "P", "Dmax"))
        self.B = block_offsets(self.g, self.Dmax)
        self._gene_of = {name: i for i, name in enumerate(self.genes)}

    @cached_property
    def gene_offsets(self) -> np.ndarray:
        return self.root["index/gene_offsets"][:].astype(np.int64)

    @cached_property
    def level_offsets(self) -> np.ndarray:
        return self.root["index/level_offsets"][:].astype(np.int64)

    @property
    def n_rows(self) -> int:
        return int(self.gene_offsets[-1])

    def gene(self, gene: str | int) -> "Gene":
        gi = gene if isinstance(gene, (int, np.integer)) else self._gene_of.get(gene)
        if gi is None or not 0 <= gi < len(self.genes):
            raise KeyError(gene)
        return Gene(self, int(gi))

    def fraction(self, level: int, n_gene: int) -> float:
        """F[level]: the share of a gene's rows in levels 0..level."""
        return 1.0 if level >= self.Dmax or not n_gene else min(1.0, self.P * 4 ** level / n_gene)

    def read_rows(self, name: str, start: int, end: int) -> np.ndarray:
        return self.root[name][start:end]

    @cached_property
    def _category_names(self) -> dict[str, np.ndarray]:
        return {c: np.asarray(self.root[a][:], dtype=object) for c, a in self.categories.items()}

    def column_array(self, name: str, values: np.ndarray) -> pa.Array:
        if name in self.categories:
            names = pa.array(self._category_names[name].tolist(), type=pa.string())
            return pa.DictionaryArray.from_arrays(pa.array(values.astype(np.int32)), names)
        return pa.array(values)

    def roi(self, xmin, ymin, xmax, ymax, genes: Sequence[str] | None = None, exact: bool = True,
            columns: Sequence[str] = ()) -> pa.Table:
        names = self.genes if genes is None else list(genes)
        tables = []
        for name in names:
            t = self.gene(name).roi(xmin, ymin, xmax, ymax, exact=exact, columns=columns)
            tables.append(t.append_column("gene", pa.array([name] * t.num_rows, pa.string())))
        if not tables:
            return pa.table({"x": pa.array([], pa.float32()), "y": pa.array([], pa.float32()),
                             "gene": pa.array([], pa.string())})
        return pa.concat_tables(tables)


class Gene:
    def __init__(self, store: Store, gi: int):
        self.store = store
        self.index = gi
        self.name = store.genes[gi]
        self.start = int(store.gene_offsets[gi])
        self.end = int(store.gene_offsets[gi + 1])
        self.level_offsets = store.level_offsets[gi]

    def __len__(self) -> int:
        return self.end - self.start

    @cached_property
    def cell_index(self) -> np.ndarray:
        return self.store.root["index/cell_index"][self.index].astype(np.int64)

    def _stop(self, levels: int | None) -> int:
        if levels is None or levels >= self.store.Dmax:
            return self.end
        return int(self.level_offsets[levels + 1])

    def coords(self, levels: int | None = None) -> np.ndarray:
        return self.store.read_rows("coords", self.start, self._stop(levels))

    def table(self, columns: Sequence[str] | None = None, levels: int | None = None) -> pa.Table:
        stop = self._stop(levels)
        return self._table([(self.start, stop)], columns)

    def _table(self, spans, columns) -> pa.Table:
        columns = self.store.columns if columns is None else list(columns)
        xy = (np.concatenate([self.store.read_rows("coords", s, e) for s, e in spans])
              if spans else np.empty((0, 2), np.float32))
        out = {"x": pa.array(xy[:, 0]), "y": pa.array(xy[:, 1])}
        for c in columns:
            vals = np.concatenate([self.store.read_rows(c, s, e) for s, e in spans]) if spans \
                else np.empty(0, self.store.root[c].dtype)
            out[c] = self.store.column_array(c, vals)
        return pa.table(out)

    def roi_ranges(self, xmin, ymin, xmax, ymax,
                   max_gap_rows: int = DEFAULT_MAX_GAP_ROWS) -> list[tuple[int, int]]:
        """Coalesced absolute row ranges covering the box at every level; the
        same cellsInBox -> rangesFor -> coalesce the viewer runs."""
        s = self.store
        ranges = []
        for d in range(s.Dmax + 1):
            cells = cells_in_box((xmin, ymin, xmax, ymax), d + s.g, s.extent)
            ranges.extend(coalesce(ranges_for(self.cell_index, self.start, d, cells, s.g, s.Dmax),
                                   max_gap_rows))
        return [(r.start, r.end) for r in coalesce(ranges, max_gap_rows)]

    def roi(self, xmin, ymin, xmax, ymax, exact: bool = True,
            columns: Sequence[str] = ()) -> pa.Table:
        """Transcripts of this gene in the box; never reads the gene's full array.
        exact=False keeps the overhang of the cells the box touches."""
        t = self._table(self.roi_ranges(xmin, ymin, xmax, ymax), columns)
        if exact and t.num_rows:
            x = t.column("x").to_numpy()
            y = t.column("y").to_numpy()
            t = t.filter(pa.array((x >= xmin) & (x <= xmax) & (y >= ymin) & (y <= ymax)))
        return t
