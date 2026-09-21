"""Tests for batch_pipeline/merge_post_xenium.py: image-axes handling, the
level-aware alignment transform, block-wise downsampling and brightfield
inversion."""

import numpy as np
import pytest

import merge_post_xenium as mpx


def affine(scale: float, tx: float = 0.0, ty: float = 0.0, rot_deg: float = 0.0):
    """A Xenium Explorer style matrix: (x, y), aligned full-res -> morph full-res."""
    th = np.radians(rot_deg)
    A = scale * np.array([[np.cos(th), -np.sin(th)], [np.sin(th), np.cos(th)]])
    return np.array([[A[0, 0], A[0, 1], tx], [A[1, 0], A[1, 1], ty], [0, 0, 1]])


class TestPlaneSource:
    def test_two_dimensional_source_is_one_plane(self):
        a = np.arange(6 * 5, dtype=np.uint16).reshape(6, 5)
        s = mpx.PlaneSource(a, "YX")
        assert (s.mode, s.nplanes, s.hw) == ("single", 1, (6, 5))
        assert np.array_equal(s.read(0, 1, 3, 0, 5), a[1:3, 0:5])

    def test_planar_multichannel_source(self):
        a = np.arange(3 * 6 * 5, dtype=np.uint16).reshape(3, 6, 5)
        s = mpx.PlaneSource(a, "CYX")
        assert (s.mode, s.nplanes, s.hw) == ("plane", 3, (6, 5))
        assert np.array_equal(s.read(2, 0, 6, 0, 5), a[2])

    def test_interleaved_rgb_source_counts_samples_not_rows(self):
        # the bug this guards: reading (Y, X, S) as channel-first reported a
        # 60680 x 24096 post-Xenium H&E as "60680 channels"
        a = np.arange(6 * 5 * 3, dtype=np.uint16).reshape(6, 5, 3)
        s = mpx.PlaneSource(a, "YXS")
        assert (s.mode, s.nplanes, s.hw) == ("sample", 3, (6, 5))
        assert np.array_equal(s.read(1, 0, 6, 0, 5), a[..., 1])


class TestScaledInverse:
    def test_pull_transform_inverts_the_explorer_matrix(self):
        M = affine(1.29, 100.0, -50.0, rot_deg=-89.9)
        mat, off = mpx.scaled_inverse(M, 0)
        p_aligned = np.array([123.0, 456.0])                  # (x, y)
        p_morph = M[:2, :2] @ p_aligned + M[:2, 2]
        pulled = mat @ np.array([p_morph[1], p_morph[0]]) + off   # (row, col)
        assert np.allclose(pulled, [p_aligned[1], p_aligned[0]])

    def test_src_level_defaults_to_dst_level(self):
        # the behaviour the batch pipeline had before differing pyramid depths
        # were supported, kept intact
        M = affine(2.0, 10.0, 20.0)
        for lvl in (0, 3):
            a_mat, a_off = mpx.scaled_inverse(M, lvl)
            b_mat, b_off = mpx.scaled_inverse(M, lvl, lvl)
            assert np.allclose(a_mat, b_mat)
            assert np.allclose(a_off, b_off)

    @pytest.mark.parametrize("dst_level,src_level", [(0, 0), (3, 3), (3, 2), (7, 6)])
    def test_level_pair_maps_morph_level_px_to_aligned_level_px(self, dst_level, src_level):
        # a post-Xenium image with a shallower pyramid than the morphology image
        # has its coarsest level stand in, e.g. morph level 7 from aligned level 6
        M = affine(1.29, 100.0, -50.0, rot_deg=-89.9)
        mat, off = mpx.scaled_inverse(M, dst_level, src_level)
        p_dst = np.array([40.0, 70.0])                            # (x, y)
        p_morph = p_dst * 2 ** dst_level
        p_aligned = np.linalg.solve(M[:2, :2], p_morph - M[:2, 2])
        p_src = p_aligned / 2 ** src_level
        pulled = mat @ np.array([p_dst[1], p_dst[0]]) + off       # (row, col)
        assert np.allclose(pulled, [p_src[1], p_src[0]])


class TestDownsampleInto:
    @staticmethod
    def naive(src, dH, dW):
        return (src[:, :2 * dH, :2 * dW].astype(np.float32)
                .reshape(src.shape[0], dH, 2, dW, 2).mean(axis=(2, 4)).astype(src.dtype))

    def test_matches_a_whole_array_two_by_two_mean(self):
        rng = np.random.default_rng(0)
        src = rng.integers(0, 5000, (3, 40, 36)).astype(np.uint16)
        dst = np.zeros((3, 20, 18), np.uint16)
        mpx.downsample_into(dst, src, workers=2)
        assert np.array_equal(dst, self.naive(src, 20, 18))

    def test_correct_across_block_seams(self, monkeypatch):
        # the point of the block loop is never materializing a float32 copy of a
        # whole level (~209 GiB for a 38 x 27328 x 54002 merge), so the seams
        # between blocks are the thing that can go wrong
        monkeypatch.setattr(mpx, "DBLOCK", 4)
        rng = np.random.default_rng(1)
        src = rng.integers(0, 5000, (2, 30, 26)).astype(np.uint16)
        dst = np.zeros((2, 15, 13), np.uint16)
        mpx.downsample_into(dst, src, workers=3)
        assert np.array_equal(dst, self.naive(src, 15, 13))

    def test_crops_odd_edges(self):
        rng = np.random.default_rng(2)
        src = rng.integers(0, 5000, (1, 41, 37)).astype(np.uint16)
        dst = np.zeros((1, 20, 18), np.uint16)
        mpx.downsample_into(dst, src, workers=1)
        assert np.array_equal(dst, self.naive(src, 20, 18))


class TestWarpInto:
    IDENTITY = affine(1.0)

    def warp(self, dst_shape, src_value, **kw):
        src = mpx.PlaneSource(np.full((10, 10), src_value, np.uint16), "YX")
        mat, off = mpx.scaled_inverse(self.IDENTITY, 0)
        dst = np.zeros(dst_shape, np.uint16)
        mpx.warp_into(dst, src, 0, mat, off, workers=1, quiet=True, **kw)
        return dst

    def test_identity_transform_reproduces_the_source(self):
        dst = self.warp((20, 20), 50)
        assert dst[0, 0] == 50
        assert dst[9, 9] == 50

    def test_inversion_happens_before_the_warp(self):
        # inverting after warping would turn every pixel outside the aligned
        # image white; brightfield tissue should read bright and the rest black
        plain = self.warp((20, 20), 50)
        inverted = self.warp((20, 20), 50, invert_ref=255)
        assert plain[0, 0] == 50
        assert inverted[0, 0] == 205
        assert plain[15, 15] == 0
        assert inverted[15, 15] == 0

    def test_max_compositing_keeps_the_brighter_of_two_matrices(self):
        src = mpx.PlaneSource(np.full((10, 10), 50, np.uint16), "YX")
        mat, off = mpx.scaled_inverse(self.IDENTITY, 0)
        dst = np.full((10, 10), 70, np.uint16)
        mpx.warp_into(dst, src, 0, mat, off, workers=1, quiet=True, combine="max")
        assert dst[0, 0] == 70


class TestChannelMetadata:
    def test_rgb_round_keeps_its_natural_colours(self):
        plan = [{"name": f"m{i}"} for i in range(6)]
        plan += [{"name": "HE_R", "rgb": True, "plane": 0},
                 {"name": "HE_G", "rgb": True, "plane": 1},
                 {"name": "HE_B", "rgb": True, "plane": 2}]
        colors = mpx.channel_colors(plan)
        assert colors[:4] == mpx.FIRST_COLORS
        assert colors[4:6] == ["FFFFFF", "FFFFFF"]
        assert colors[6:] == mpx.RGB_COLORS

    def test_rgb_plane_names_ignore_the_single_ome_channel_name(self):
        # an interleaved RGB file declares one <Channel> covering all three
        # samples, so its OME name describes the image, not the planes
        assert mpx.plane_names("unused.ome.tif", 3, "sample") == ["R", "G", "B"]

    def test_non_rgb_sample_planes_fall_back_to_indices(self):
        assert mpx.plane_names("unused.ome.tif", 2, "sample") == ["s0", "s1"]


class TestMorphSources:
    """morph_sources takes the RUN directory, because the morphology image may
    live in a morphology_focus/ subdirectory or as a single
    morphology_focus.ome.tif at the run root."""

    def run_dir(self, tmp_path, *names, flat=False):
        d = tmp_path if flat else tmp_path / "morphology_focus"
        d.mkdir(exist_ok=True)
        for n in names:
            (d / n).write_bytes(b"")
        return str(tmp_path)

    def test_recognizes_the_pre_v4_multi_file_layout(self, tmp_path):
        root = self.run_dir(tmp_path, "morphology_focus_0000.ome.tif",
                            "morphology_focus_0001.ome.tif")
        mode, files = mpx.morph_sources(root)
        assert mode == "multi"
        assert [f.rsplit("/", 1)[-1] for f in files] == [
            "morphology_focus_0000.ome.tif", "morphology_focus_0001.ome.tif"]

    def test_recognizes_the_xoa_v4_per_marker_layout(self, tmp_path):
        root = self.run_dir(tmp_path, "ch0000_dapi.ome.tif",
                            "ch0001_atp1a1.ome.tif")
        mode, files = mpx.morph_sources(root)
        assert mode == "multi"
        assert len(files) == 2

    def test_recognizes_a_single_combined_file_in_the_directory(self, tmp_path):
        root = self.run_dir(tmp_path, "morphology_focus.ome.tif")
        mode, files = mpx.morph_sources(root)
        assert mode == "single"
        assert files[0].endswith("morphology_focus/morphology_focus.ome.tif")

    def test_recognizes_a_single_combined_file_at_the_run_root(self, tmp_path):
        """Some runs ship morphology_focus.ome.tif with no directory at all."""
        root = self.run_dir(tmp_path, "morphology_focus.ome.tif", flat=True)
        mode, files = mpx.morph_sources(root)
        assert mode == "single"
        assert files[0].endswith("morphology_focus.ome.tif")
        assert "morphology_focus/" not in files[0]

    def test_a_directory_wins_over_a_file_at_the_root(self, tmp_path):
        (tmp_path / "morphology_focus.ome.tif").write_bytes(b"")
        root = self.run_dir(tmp_path, "ch0000_dapi.ome.tif")
        mode, files = mpx.morph_sources(root)
        assert mode == "multi"
        assert files[0].endswith("morphology_focus/ch0000_dapi.ome.tif")

    def test_refuses_an_unrecognizable_directory(self, tmp_path):
        root = self.run_dir(tmp_path, "a.ome.tif", "b.ome.tif")
        with pytest.raises(SystemExit):
            mpx.morph_sources(root)

    def test_refuses_a_run_with_no_morphology_at_all(self, tmp_path):
        with pytest.raises(SystemExit) as e:
            mpx.morph_sources(str(tmp_path))
        assert "morphology_focus" in str(e.value)


class TestMorphPixelUm:
    """0.2125 is right for every run seen so far, but it is a field in
    experiment.xenium rather than an instrument invariant, so the image and
    the run spec both win over the constant."""

    def test_prefers_the_images_own_physical_size(self, monkeypatch):
        monkeypatch.setattr(mpx, "tif_pixel_um", lambda _p: 0.5)
        assert mpx.morph_pixel_um("morph.tif", None) == 0.5

    def test_falls_back_to_pixel_size_in_experiment_xenium(self, monkeypatch, tmp_path):
        monkeypatch.setattr(mpx, "tif_pixel_um", lambda _p: None)
        (tmp_path / "experiment.xenium").write_text('{"pixel_size": 0.4250}')
        assert mpx.morph_pixel_um("morph.tif", str(tmp_path)) == 0.4250

    def test_a_malformed_run_spec_does_not_crash_the_merge(self, monkeypatch, tmp_path):
        monkeypatch.setattr(mpx, "tif_pixel_um", lambda _p: None)
        (tmp_path / "experiment.xenium").write_text("{truncated")
        said = []
        assert mpx.morph_pixel_um(
            "morph.tif", str(tmp_path), log=said.append) == mpx.MORPH_PX_UM
        assert any("could not read pixel_size" in m for m in said)

    def test_falls_back_to_the_constant_and_says_so(self, monkeypatch, tmp_path):
        monkeypatch.setattr(mpx, "tif_pixel_um", lambda _p: None)
        said = []
        assert mpx.morph_pixel_um(
            "morph.tif", str(tmp_path), log=said.append) == mpx.MORPH_PX_UM
        assert said and "WARNING" in said[0]
