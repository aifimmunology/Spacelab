"""Hilbert additive-LOD transcript store: build, read and verify.

Needs the `hlod` extra (numpy, pyarrow, zarr>=3): pip install 'spacelab[hlod]'.
"""

from .read import Gene, Store, open

__all__ = ["Gene", "Store", "open"]
