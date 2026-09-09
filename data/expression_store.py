"""Bounded-memory helpers for the browser-facing cell-expression matrix."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterator, Mapping, Sequence

import numpy as np
import scipy.sparse


EXPRESSION_ROW_CHUNK = 65_536
EXPRESSION_GENE_BATCH = 8
MAX_EXPRESSION_DENSE_BLOCK_BYTES = (
    EXPRESSION_ROW_CHUNK * EXPRESSION_GENE_BATCH * np.dtype(np.float32).itemsize
)


@dataclass(frozen=True)
class ExpressionAlignment:
    matrix: scipy.sparse.csr_matrix
    missing_cell_count: int
    missing_cell_fraction: float
    missing_cells_zero_filled: bool


def align_expression_rows(
    matrix,
    source_row_names: Sequence[str],
    target_row_names: Sequence[str],
) -> ExpressionAlignment:
    """Align a cell-by-gene matrix without allocating a dense target matrix."""
    if getattr(matrix, "ndim", None) != 2:
        raise ValueError("cell-expression matrix must be two-dimensional")
    if matrix.shape[0] != len(source_row_names):
        raise ValueError("source row names must match the expression-matrix row count")

    source = (
        matrix.tocsr().astype(np.float32, copy=False)
        if scipy.sparse.issparse(matrix)
        else scipy.sparse.csr_matrix(np.asarray(matrix, dtype=np.float32))
    )
    row_of = {str(name): row for row, name in enumerate(source_row_names)}
    source_rows = np.fromiter(
        (row_of.get(str(name), -1) for name in target_row_names),
        dtype=np.int64,
        count=len(target_row_names),
    )
    matched_target_rows = np.flatnonzero(source_rows >= 0)
    missing_count = len(target_row_names) - matched_target_rows.size

    if matched_target_rows.size:
        selected = source[source_rows[matched_target_rows]].tocoo(copy=False)
        aligned = scipy.sparse.csr_matrix(
            (
                selected.data,
                (matched_target_rows[selected.row], selected.col),
            ),
            shape=(len(target_row_names), source.shape[1]),
            dtype=np.float32,
        )
    else:
        aligned = scipy.sparse.csr_matrix(
            (len(target_row_names), source.shape[1]), dtype=np.float32
        )

    missing_fraction = missing_count / len(target_row_names) if target_row_names else 0.0
    return ExpressionAlignment(
        matrix=aligned,
        missing_cell_count=int(missing_count),
        missing_cell_fraction=float(missing_fraction),
        missing_cells_zero_filled=missing_count > 0,
    )


def iter_dense_expression_blocks(
    matrix,
    *,
    row_chunk: int = EXPRESSION_ROW_CHUNK,
    gene_batch: int = EXPRESSION_GENE_BATCH,
) -> Iterator[tuple[slice, slice, np.ndarray]]:
    """Yield C-contiguous float32 blocks with a fixed upper memory bound."""
    if getattr(matrix, "ndim", None) != 2:
        raise ValueError("cell-expression matrix must be two-dimensional")
    if row_chunk <= 0 or gene_batch <= 0:
        raise ValueError("expression block dimensions must be positive")

    n_cells, n_genes = matrix.shape
    for row_start in range(0, n_cells, row_chunk):
        row_stop = min(row_start + row_chunk, n_cells)
        for gene_start in range(0, n_genes, gene_batch):
            gene_stop = min(gene_start + gene_batch, n_genes)
            source = matrix[row_start:row_stop, gene_start:gene_stop]
            dense = source.toarray(order="C") if scipy.sparse.issparse(source) else source
            block = np.asarray(dense, dtype=np.float32, order="C")
            yield slice(row_start, row_stop), slice(gene_start, gene_stop), block


def write_dense_expression_array(
    cells_group,
    matrix,
    *,
    compressor,
    row_chunk: int = EXPRESSION_ROW_CHUNK,
    gene_batch: int = EXPRESSION_GENE_BATCH,
):
    """Write ``cells/X`` in bounded blocks, with one gene per storage chunk.

    The public array keeps the historical cell-by-gene shape and path. A
    one-gene chunk width prevents a single-gene browser request from decoding
    adjacent genes, while the bounded row dimension avoids giant all-cell
    chunks for million-cell datasets.
    """
    if getattr(matrix, "ndim", None) != 2:
        raise ValueError("cell-expression matrix must be two-dimensional")
    if row_chunk <= 0 or gene_batch <= 0:
        raise ValueError("expression block dimensions must be positive")

    n_cells, n_genes = matrix.shape
    if "X" in cells_group:
        del cells_group["X"]
    target = cells_group.create_dataset(
        "X",
        shape=(n_cells, n_genes),
        chunks=(max(1, min(n_cells, row_chunk)), 1),
        dtype=np.float32,
        compressor=compressor,
        fill_value=0.0,
        overwrite=True,
    )
    target.attrs.update(
        {
            "encoding-type": "array",
            "encoding-version": "0.2.0",
            "assistant-storage-layout": "cell_by_gene_column_chunks_v1",
        }
    )
    for row_slice, gene_slice, block in iter_dense_expression_blocks(
        matrix, row_chunk=row_chunk, gene_batch=gene_batch
    ):
        target[row_slice, gene_slice] = block
    return target


def cells_output_attrs(source_attrs: Mapping, actual_cell_count: int) -> dict:
    """Copy source cell metadata while making the written row count authoritative."""
    if actual_cell_count < 0:
        raise ValueError("actual cell count cannot be negative")
    attrs = dict(source_attrs)
    attrs["number_cells"] = int(actual_cell_count)
    return attrs
