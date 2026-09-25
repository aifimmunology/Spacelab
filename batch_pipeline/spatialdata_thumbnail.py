# /// script
# requires-python = ">=3.10"
# dependencies = ["zarr>=3", "numpy", "pillow"]
# ///
"""Write the landing-page thumbnail.png for a SpatialData tissue.

The app reads SpatialData stores as-is (manifest `dataSourceType: "spatialData"`),
but a card's preview is still `<uuid>-spatial-viz.zarr/thumbnail.png`, which a
SpatialData store doesn't have. This renders one into the store root, where
zarr/SpatialData readers ignore it. Without it the card shows "No preview".

    uv run batch_pipeline/spatialdata_thumbnail.py <store.zarr> --image morphology_focus

Standalone (not part of prep_xenium_data.py) because SpatialData writes zarr v3,
and the prep environment pins zarr<3. The compositing follows prep's
_render_thumbnail: tinted channels max-composited rather than summed (summing
saturates co-stained tissue to white), a per-channel percentile stretch, and an
auto-gamma that puts median tissue brightness at a fixed target. Tints are the
app's default channel colors, so the card matches what the viewer opens with.
"""

import argparse
import json
import os
import sys

import numpy as np
import zarr
from PIL import Image

OUT_DIM = 512
MIN_DIM = 512
MAX_DIM = 2048
MAX_CHANNELS = 4
LO_PCT = 25.0
HI_PCT = 99.9
TARGET_LUM = 0.22
GAMMA_RANGE = (0.7, 2.2)
MIN_REL_SIGNAL = 0.02
# CHANNEL_DEFAULT_COLORS in src/config/constants.ts
TINTS = np.array(
    [[0, 26, 255], [0, 255, 0], [255, 0, 255], [255, 255, 0], [0, 255, 255], [255, 0, 0]],
    dtype=np.float32,
) / 255.0


def pick_level(image) -> str:
    """Smallest pyramid level still >= MIN_DIM across, skipping any larger than
    MAX_DIM so a shallow pyramid can't make us decompress a whole slide."""
    paths = [d["path"] for d in image.attrs["ome"]["multiscales"][0]["datasets"]] \
        if "ome" in image.attrs else \
        [d["path"] for d in image.attrs["multiscales"][0]["datasets"]]
    levels = [(p, max(image[p].shape[-2:])) for p in paths]
    usable = [lv for lv in levels if lv[1] <= MAX_DIM] or [min(levels, key=lambda lv: lv[1])]
    big_enough = [lv for lv in usable if lv[1] >= MIN_DIM]
    if big_enough:
        return min(big_enough, key=lambda lv: lv[1])[0]
    return max(usable, key=lambda lv: lv[1])[0]


def render(image) -> Image.Image:
    arr = image[pick_level(image)]  # [c, y, x]
    n_chan = min(arr.shape[0], MAX_CHANNELS)

    layers = []
    for i in range(n_chan):
        plane = np.asarray(arr[i], dtype=np.float32)
        lo = float(np.percentile(plane, LO_PCT))
        hi = float(np.percentile(plane, HI_PCT))
        if hi <= lo:
            hi = lo + 1.0
        layers.append((plane, lo, hi, TINTS[i % len(TINTS)]))

    # A blank channel's noise floor, stretched to full range, washes the frame in
    # its tint; drop channels whose range is negligible next to the widest.
    if len(layers) > 1:
        widest = max(hi - lo for _, lo, hi, _ in layers)
        layers = [lay for lay in layers if lay[2] - lay[1] >= MIN_REL_SIGNAL * widest] or layers

    h, w = arr.shape[-2:]
    rgb = np.zeros((h, w, 3), dtype=np.float32)
    for plane, lo, hi, tint in layers:
        norm = np.clip((plane - lo) / (hi - lo), 0.0, 1.0)
        np.maximum(rgb, norm[:, :, None] * tint[None, None, :], out=rgb)

    signal = rgb.max(axis=2)
    signal = signal[signal > 0.02]
    if signal.size:
        median = float(np.median(signal))
        if 0.01 < median < 0.99:
            rgb **= float(np.clip(np.log(TARGET_LUM) / np.log(median), *GAMMA_RANGE))

    img = Image.fromarray(np.clip(rgb * 255.0, 0, 255).astype(np.uint8))
    if max(img.size) > OUT_DIM:
        scale = OUT_DIM / max(img.size)
        img = img.resize((max(1, int(img.width * scale)), max(1, int(img.height * scale))),
                         Image.LANCZOS)
    return img


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("store", help="path to the <uuid>-spatial-viz.zarr SpatialData store")
    ap.add_argument("--image", help="images/<name> element to render (default: the only one)")
    ap.add_argument("--out", help="write here instead of <store>/thumbnail.png")
    ap.add_argument("--force", action="store_true", help="overwrite an existing thumbnail.png")
    args = ap.parse_args(argv)

    root = zarr.open_group(args.store, mode="r")
    images = sorted(root["images"].group_keys()) if "images" in root else []
    if args.image:
        if args.image not in images:
            print(f"no image '{args.image}' in {args.store} (has: {', '.join(images)})",
                  file=sys.stderr)
            return 1
        name = args.image
    elif len(images) == 1:
        name = images[0]
    else:
        print(f"{args.store} has {len(images)} images ({', '.join(images)}); pass --image",
              file=sys.stderr)
        return 1

    out = args.out or os.path.join(args.store, "thumbnail.png")
    if os.path.exists(out) and not args.force:
        print(f"{out} exists; pass --force to overwrite", file=sys.stderr)
        return 1
    render(root["images"][name]).save(out)
    print(json.dumps({"thumbnail": out, "image": name}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
