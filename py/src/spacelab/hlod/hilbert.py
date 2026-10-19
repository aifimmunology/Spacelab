"""Hilbert curve index on a 2^order x 2^order grid.

The standard iterative xy2d (Wikipedia's), fixed so the TypeScript client
(src/hlod/hilbert.ts) produces identical indices. Its prefix property is what
the store relies on: the depth-m cell of a point is the top 2m bits of its
order-K index, so every quadtree cell is one contiguous run of h-sorted rows.
"""

import numpy as np

# Rows per vectorized block; bounds the temporaries to a few hundred MB.
BLOCK = 10_000_000


def xy2d_scalar(order: int, x: int, y: int) -> int:
    n = 1 << order
    d = 0
    s = n >> 1
    while s > 0:
        rx = 1 if x & s else 0
        ry = 1 if y & s else 0
        d += s * s * ((3 * rx) ^ ry)
        if ry == 0:
            if rx == 1:
                x = n - 1 - x  # n, not s
                y = n - 1 - y
            x, y = y, x
        s >>= 1
    return d


def d2xy_scalar(order: int, d: int) -> tuple[int, int]:
    """Inverse of xy2d_scalar; used by the tests only."""
    x = y = 0
    t = d
    s = 1
    n = 1 << order
    while s < n:
        rx = 1 & (t // 2)
        ry = 1 & (t ^ rx)
        if ry == 0:
            if rx == 1:
                x = s - 1 - x
                y = s - 1 - y
            x, y = y, x
        x += s * rx
        y += s * ry
        t //= 4
        s <<= 1
    return x, y


def _xy2d_block(order: int, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    n = np.uint32((1 << order) - 1)
    x = x.astype(np.uint32, copy=True)
    y = y.astype(np.uint32, copy=True)
    # uint64: at order 16 the last step can add 3 * 4^15 to a sum near 4^16.
    d = np.zeros(x.shape, dtype=np.uint64)
    s = 1 << (order - 1)
    while s > 0:
        rx = (x & np.uint32(s)) != 0
        ry = (y & np.uint32(s)) != 0
        d += np.uint64(s * s) * ((3 * rx.astype(np.uint64)) ^ ry.astype(np.uint64))
        flip = ~ry & rx
        x[flip] = n - x[flip]
        y[flip] = n - y[flip]
        swap = ~ry
        x[swap], y[swap] = y[swap], x[swap].copy()
        s >>= 1
    return d


def xy2d(order: int, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """Vectorized xy2d. uint32 for order <= 16, else uint64."""
    if order < 1:
        return np.zeros(np.shape(x), dtype=np.uint32)
    x = np.asarray(x)
    y = np.asarray(y)
    out_dtype = np.uint32 if order <= 16 else np.uint64
    out = np.empty(x.shape, dtype=out_dtype)
    flat_x, flat_y, flat_out = x.reshape(-1), y.reshape(-1), out.reshape(-1)
    for a in range(0, flat_x.size, BLOCK):
        flat_out[a:a + BLOCK] = _xy2d_block(order, flat_x[a:a + BLOCK], flat_y[a:a + BLOCK])
    return out


def quantize(v: np.ndarray, v0: float, size: float, bits: int) -> np.ndarray:
    """floor((v - v0) / size * 2^bits), clamped to [0, 2^bits - 1], as uint32."""
    n = 1 << bits
    q = np.floor((np.asarray(v, dtype=np.float64) - v0) / size * n)
    return np.clip(q, 0, n - 1).astype(np.uint32)
