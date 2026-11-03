import numpy as np

from spacelab.hlod.hashing import GOLDEN, gene_xy_key, splitmix64, splitmix64_scalar


def test_published_sequence():
    # splitmix64 seeded with 1234567 (Vigna's reference implementation).
    expected = [6457827717110365317, 3203168211198807973, 9817491932198370423]
    state = 1234567
    for want in expected:
        assert splitmix64_scalar(state) == want
        assert int(splitmix64(np.array([state], np.uint64))[0]) == want
        state = (state + GOLDEN) % (1 << 64)


def test_vectorized_matches_scalar():
    keys = np.random.default_rng(0).integers(0, 1 << 63, 1000, dtype=np.uint64)
    got = splitmix64(keys)
    assert all(int(got[i]) == splitmix64_scalar(int(keys[i])) for i in range(1000))


def test_gene_xy_key_collides_only_on_identical_points():
    x = np.array([1.5, 1.5, 2.0], np.float32)
    y = np.array([3.0, 3.0, 3.0], np.float32)
    k = gene_xy_key(4, x, y)
    assert k[0] == k[1] != k[2]
    assert gene_xy_key(5, x, y)[0] != k[0]
