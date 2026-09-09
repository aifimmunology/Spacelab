import numpy as np
import pytest
import scipy.sparse

from expression_store import (
    EXPRESSION_GENE_BATCH,
    EXPRESSION_ROW_CHUNK,
    MAX_EXPRESSION_DENSE_BLOCK_BYTES,
    align_expression_rows,
    cells_output_attrs,
    iter_dense_expression_blocks,
    write_dense_expression_array,
)


def test_sparse_alignment_zero_fills_missing_rows_and_records_exact_fraction():
    source = scipy.sparse.csr_matrix(
        np.array([[1, 2], [3, 4], [5, 6]], dtype=np.float32)
    )

    result = align_expression_rows(source, ["a", "b", "c"], ["c", "missing", "a"])

    np.testing.assert_array_equal(
        result.matrix.toarray(),
        np.array([[5, 6], [0, 0], [1, 2]], dtype=np.float32),
    )
    assert scipy.sparse.isspmatrix_csr(result.matrix)
    assert result.missing_cell_count == 1
    assert result.missing_cell_fraction == 1 / 3
    assert result.missing_cells_zero_filled is True


def test_default_dense_blocks_have_a_two_mib_peak_bound():
    matrix = scipy.sparse.csr_matrix(
        (EXPRESSION_ROW_CHUNK + 1, EXPRESSION_GENE_BATCH + 1), dtype=np.float32
    )
    total_elements = 0
    maximum_bytes = 0

    for _rows, _genes, block in iter_dense_expression_blocks(matrix):
        total_elements += block.size
        maximum_bytes = max(maximum_bytes, block.nbytes)

    assert MAX_EXPRESSION_DENSE_BLOCK_BYTES == 2 * 1024 * 1024
    assert maximum_bytes <= MAX_EXPRESSION_DENSE_BLOCK_BYTES
    assert total_elements == matrix.shape[0] * matrix.shape[1]


class _FakeArray:
    def __init__(self, shape, chunks, dtype):
        self.data = np.zeros(shape, dtype=dtype)
        self.chunks = chunks
        self.attrs = {}

    def __setitem__(self, key, value):
        self.data[key] = value


class _FakeGroup(dict):
    def create_dataset(self, name, *, shape, chunks, dtype, **_kwargs):
        result = _FakeArray(shape, chunks, dtype)
        self[name] = result
        return result


def test_expression_writer_preserves_x_contract_with_column_chunks():
    matrix = scipy.sparse.csr_matrix(
        np.arange(35, dtype=np.float32).reshape((7, 5))
    )
    group = _FakeGroup({"X": object()})

    result = write_dense_expression_array(
        group,
        matrix,
        compressor=object(),
        row_chunk=3,
        gene_batch=2,
    )

    assert group["X"] is result
    assert result.chunks == (3, 1)
    assert result.attrs["assistant-storage-layout"] == "cell_by_gene_column_chunks_v1"
    np.testing.assert_array_equal(result.data, matrix.toarray())


def test_actual_written_cell_count_overrides_source_segmentation_count():
    assert cells_output_attrs({"number_cells": 100, "major_version": 6}, 83) == {
        "number_cells": 83,
        "major_version": 6,
    }


def test_expression_writer_round_trips_real_zarr_when_available(tmp_path):
    zarr = pytest.importorskip("zarr")
    numcodecs = pytest.importorskip("numcodecs")
    group = zarr.open_group(str(tmp_path / "cells"), mode="w")
    matrix = scipy.sparse.csr_matrix(
        np.arange(35, dtype=np.float32).reshape((7, 5))
    )

    write_dense_expression_array(
        group,
        matrix,
        compressor=numcodecs.Blosc(cname="zstd", clevel=1),
        row_chunk=3,
        gene_batch=2,
    )

    reopened = zarr.open_group(str(tmp_path / "cells"), mode="r")["X"]
    assert reopened.chunks == (3, 1)
    np.testing.assert_array_equal(reopened[:], matrix.toarray())


def test_anndata_without_x_can_be_written_before_manual_x_when_available(tmp_path):
    anndata = pytest.importorskip("anndata")
    zarr = pytest.importorskip("zarr")
    numcodecs = pytest.importorskip("numcodecs")
    matrix = scipy.sparse.csr_matrix(
        np.arange(12, dtype=np.float32).reshape((4, 3))
    )
    adata = anndata.AnnData(X=matrix)
    output = tmp_path / "cells"

    expression_matrix = adata.X
    adata.X = None
    adata.write_zarr(output)
    adata.X = expression_matrix
    group = zarr.open_group(str(output), mode="a")
    write_dense_expression_array(
        group,
        expression_matrix,
        compressor=numcodecs.Blosc(cname="zstd", clevel=1),
        row_chunk=2,
        gene_batch=2,
    )

    np.testing.assert_array_equal(group["X"][:], matrix.toarray())
