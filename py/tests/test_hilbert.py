import numpy as np

from spacelab.hlod.hilbert import d2xy_scalar, quantize, xy2d, xy2d_scalar

ORDER1 = {(0, 0): 0, (0, 1): 1, (1, 1): 2, (1, 0): 3}
ORDER2 = {(0, 0): 0, (1, 0): 1, (1, 1): 2, (0, 1): 3, (0, 2): 4, (0, 3): 5, (1, 3): 6,
          (1, 2): 7, (2, 2): 8, (2, 3): 9, (3, 3): 10, (3, 2): 11, (3, 0): 15}


def test_vectors():
    for vectors, order in ((ORDER1, 1), (ORDER2, 2)):
        for (x, y), d in vectors.items():
            assert xy2d_scalar(order, x, y) == d
            assert xy2d(order, np.array([x]), np.array([y]))[0] == d


def test_order3_bijection():
    seen = {xy2d_scalar(3, x, y) for x in range(8) for y in range(8)}
    assert seen == set(range(64))
    for x in range(8):
        for y in range(8):
            assert d2xy_scalar(3, xy2d_scalar(3, x, y)) == (x, y)


def test_prefix_property():
    rng = np.random.default_rng(1)
    qx = rng.integers(0, 1 << 16, 10_000).astype(np.uint32)
    qy = rng.integers(0, 1 << 16, 10_000).astype(np.uint32)
    h = xy2d(16, qx, qy)
    for m in range(1, 9):
        shift = 16 - m
        assert (h >> np.uint32(2 * shift) == xy2d(m, qx >> shift, qy >> shift)).all()


def test_vectorized_matches_scalar():
    rng = np.random.default_rng(2)
    for order in (1, 5, 11, 16):
        x = rng.integers(0, 1 << order, 300)
        y = rng.integers(0, 1 << order, 300)
        got = xy2d(order, x, y)
        assert all(int(got[i]) == xy2d_scalar(order, int(x[i]), int(y[i])) for i in range(300))


def test_quantize_clamps():
    q = quantize(np.array([-1.0, 0.0, 0.5, 1.0, 2.0]), 0.0, 1.0, 4)
    assert q.tolist() == [0, 0, 8, 15, 15]
