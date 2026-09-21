"""Tests for merge_post_xenium.py's alignment-matrix scale check."""

import numpy as np
import merge_post_xenium


def write_matrix(tmp_path, M):
    path = tmp_path / "alignment.csv"
    np.savetxt(path, M, delimiter=",")
    return str(path)


def affine(scale: float):
    return np.array([[scale, 0, 12.5], [0, scale, -3.0], [0, 0, 1]])


def patch_pixel_size(monkeypatch, value):
    monkeypatch.setattr(merge_post_xenium, "tif_pixel_um", lambda _path: value)


class TestValidateMatrix:
    XENIUM_PX = 0.2125
    TOL = 0.05

    def test_matching_scale_passes(self, tmp_path, monkeypatch):
        # post-Xenium round at 0.425 um/px → expected affine scale = 2.0
        patch_pixel_size(monkeypatch, 0.425)
        path = write_matrix(tmp_path, affine(2.0))
        msgs = merge_post_xenium.validate_matrix(path, "round.ome.tif", self.XENIUM_PX, self.TOL)
        assert msgs == []

    def test_scale_within_tolerance_passes(self, tmp_path, monkeypatch):
        patch_pixel_size(monkeypatch, 0.425)
        path = write_matrix(tmp_path, affine(2.0 * 1.04))  # 4% off, tol 5%
        assert merge_post_xenium.validate_matrix(path, "r.tif", self.XENIUM_PX, self.TOL) == []

    def test_scale_beyond_tolerance_warns(self, tmp_path, monkeypatch):
        patch_pixel_size(monkeypatch, 0.425)
        path = write_matrix(tmp_path, affine(2.0 * 1.10))  # 10% off
        msgs = merge_post_xenium.validate_matrix(path, "r.tif", self.XENIUM_PX, self.TOL)
        assert len(msgs) == 1
        assert "deviates" in msgs[0]

    def test_rotation_does_not_break_scale(self, tmp_path, monkeypatch):
        # scale is sqrt(|det|) of the linear part, so a rotated affine still passes
        patch_pixel_size(monkeypatch, 0.425)
        theta = np.deg2rad(30)
        R = 2.0 * np.array([[np.cos(theta), -np.sin(theta)], [np.sin(theta), np.cos(theta)]])
        M = np.eye(3)
        M[:2, :2] = R
        path = write_matrix(tmp_path, M)
        assert merge_post_xenium.validate_matrix(path, "r.tif", self.XENIUM_PX, self.TOL) == []

    def test_bad_shape_rejected(self, tmp_path):
        path = write_matrix(tmp_path, np.eye(2))
        msgs = merge_post_xenium.validate_matrix(path, "r.tif", self.XENIUM_PX, self.TOL)
        assert msgs and "bad shape" in msgs[0]

    def test_bad_last_row_rejected(self, tmp_path):
        M = affine(2.0)
        M[2] = [0, 1, 1]
        path = write_matrix(tmp_path, M)
        msgs = merge_post_xenium.validate_matrix(path, "r.tif", self.XENIUM_PX, self.TOL)
        assert msgs and "bad shape/last row" in msgs[0]

    def test_unreadable_matrix_reported(self, tmp_path):
        path = tmp_path / "garbage.csv"
        path.write_text("not,a,matrix\nrows")
        msgs = merge_post_xenium.validate_matrix(str(path), "r.tif", self.XENIUM_PX, self.TOL)
        assert msgs and "could not read matrix" in msgs[0]

    def test_missing_physical_size_skips_check_with_warning(self, tmp_path, monkeypatch):
        patch_pixel_size(monkeypatch, None)
        path = write_matrix(tmp_path, affine(2.0))
        msgs = merge_post_xenium.validate_matrix(path, "r.tif", self.XENIUM_PX, self.TOL)
        assert msgs and "scale check skipped" in msgs[0]
