"""Quadtree-cell lookups shared by build, read and verify; src/hlod/cells.ts is
a port of this module and both are tested against the same fixtures."""

from dataclasses import dataclass, field

import numpy as np

from .hilbert import xy2d

DEFAULT_MAX_GAP_ROWS = 32_768  # two chunks


@dataclass(frozen=True)
class Extent:
    x0: float
    y0: float
    size: float

    @classmethod
    def from_attrs(cls, attrs: dict) -> "Extent":
        e = attrs["extent"]
        return cls(float(e["x0"]), float(e["y0"]), float(e["size"]))


def block_offsets(g: int, dmax: int) -> np.ndarray:
    """B[d]: where level d's block starts in a gene's cell_index row; B[dmax + 1]
    is the row length S."""
    sizes = [4 ** (d + g) + 1 for d in range(dmax + 1)]
    return np.concatenate([[0], np.cumsum(sizes)]).astype(np.int64)


def cell_coord(v: float, v0: float, size: float, depth: int) -> int:
    n = 1 << depth
    return int(min(max(np.floor((v - v0) / size * n), 0), n - 1))


def cells_in_box(box, depth: int, extent: Extent) -> np.ndarray:
    """Hilbert indices of every depth-`depth` cell the box touches, ascending.
    A box entirely outside the extent touches none; one partly outside is
    clamped to it."""
    xmin, ymin, xmax, ymax = box
    x1 = extent.x0 + extent.size
    y1 = extent.y0 + extent.size
    if xmax < extent.x0 or ymax < extent.y0 or xmin > x1 or ymin > y1 or xmin > xmax or ymin > ymax:
        return np.empty(0, dtype=np.int64)
    i0, i1 = (cell_coord(v, extent.x0, extent.size, depth) for v in (xmin, xmax))
    j0, j1 = (cell_coord(v, extent.y0, extent.size, depth) for v in (ymin, ymax))
    ii, jj = np.meshgrid(np.arange(i0, i1 + 1), np.arange(j0, j1 + 1), indexing="ij")
    return np.sort(xy2d(depth, ii.ravel(), jj.ravel()).astype(np.int64))


@dataclass
class Range:
    start: int  # absolute rows, [start, end)
    end: int
    cells: list[int] = field(default_factory=list)


def ranges_for(cell_index_row: np.ndarray, gene_start: int, level: int, cells, g: int,
               dmax: int) -> list[Range]:
    """Absolute row range of each listed cell of `level`, empty cells dropped."""
    b = int(block_offsets(g, dmax)[level])
    out = []
    for c in cells:
        s = int(cell_index_row[b + c])
        e = int(cell_index_row[b + c + 1])
        if e > s:
            out.append(Range(gene_start + s, gene_start + e, [int(c)]))
    return out


def coalesce(ranges: list[Range], max_gap_rows: int = DEFAULT_MAX_GAP_ROWS) -> list[Range]:
    """Merge ranges (sorted by start) whose gap is <= max_gap_rows; each merged
    range keeps the cells it covers so a read can be split back per cell."""
    out: list[Range] = []
    for r in sorted(ranges, key=lambda r: r.start):
        if out and r.start - out[-1].end <= max_gap_rows:
            out[-1].end = max(out[-1].end, r.end)
            out[-1].cells.extend(r.cells)
        else:
            out.append(Range(r.start, r.end, list(r.cells)))
    return out
