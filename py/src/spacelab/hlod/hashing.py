"""splitmix64, vectorized over uint64 arrays.

hash(k) is the first output of a splitmix64 generator whose state is k, so
hash(seed_state) reproduces the published sequence for that seed.
"""

import numpy as np

GOLDEN = 0x9E3779B97F4A7C15
_M1 = 0xBF58476D1CE4E5B9
_M2 = 0x94D049BB133111EB
_MASK = (1 << 64) - 1


def splitmix64_scalar(k: int) -> int:
    z = (k + GOLDEN) & _MASK
    z = ((z ^ (z >> 30)) * _M1) & _MASK
    z = ((z ^ (z >> 27)) * _M2) & _MASK
    return z ^ (z >> 31)


def splitmix64(k: np.ndarray) -> np.ndarray:
    z = np.asarray(k, dtype=np.uint64)
    with np.errstate(over="ignore"):  # wrapping uint64 arithmetic is the algorithm
        z = z + np.uint64(GOLDEN)
        z = (z ^ (z >> np.uint64(30))) * np.uint64(_M1)
        z = (z ^ (z >> np.uint64(27))) * np.uint64(_M2)
    return z ^ (z >> np.uint64(31))


def gene_xy_key(gene_code: int, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """Fold the bytes of (gene_code uint32, x float32, y float32) into a uint64
    key, for sources without a transcript id. Duplicate (x, y) within a gene
    share a key, so they land in the same level."""
    xb = np.ascontiguousarray(x, dtype="<f4").view("<u4").astype(np.uint64)
    yb = np.ascontiguousarray(y, dtype="<f4").view("<u4").astype(np.uint64)
    hi = (np.uint64(gene_code) << np.uint64(32)) | xb
    return hi ^ splitmix64(yb)
