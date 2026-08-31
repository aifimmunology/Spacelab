#!/usr/bin/env python3
"""QC a merged post-Xenium OME-TIFF: for each round's DAPI channel, report the
Pearson correlation against the Xenium morphology DAPI (they image the same
nuclei, so good alignment => high correlation on tissue pixels) and write an
RGB overlay PNG (morphology DAPI = magenta, round DAPI = green; aligned tissue
turns white-ish).

  python qc_alignment.py merged_tifs/TIS10736-002-001_merged.ome.tif [more.tif]
Outputs qc/<name>_<round>.png and prints one line per round.
"""

import os
import re
import sys

import numpy as np
import tifffile
from PIL import Image

QC_DIR = os.path.join(os.getcwd(), "qc")
TARGET_PX = 3000  # read the pyramid level whose long edge is closest to this


def norm(a, lo=1.0, hi=99.5):
    a = a.astype(np.float32)
    p1, p2 = np.percentile(a, [lo, hi])
    if p2 <= p1:
        return np.zeros_like(a)
    return np.clip((a - p1) / (p2 - p1), 0, 1)


def qc_one(path):
    name = re.sub(r"(_merged)?\.ome\.tif$", "", os.path.basename(path))
    with tifffile.TiffFile(path) as t:
        ch = re.findall(r"<Channel [^>]*?Name=\"([^\"]*)\"", t.ome_metadata or "")
        levels = t.series[0].levels
        sizes = [max(lvl.shape[-2:]) for lvl in levels]
        li = int(np.argmin([abs(s - TARGET_PX) for s in sizes]))
        arr = levels[li].asarray()
    print(f"{name}: {arr.shape[0]} channels at level {li} {arr.shape[-2:]}")

    morph_dapi_i = next((i for i, c in enumerate(ch) if "DAPI" in c.upper()
                         and not re.match(r"T\d+_", c)), 0)
    morph = arr[morph_dapi_i]
    tissue = morph > np.percentile(morph, 50)  # correlate on tissue-ish pixels

    for i, c in enumerate(ch):
        m = re.match(r"(T\d+)_(.*)", c)
        if not m or "DAPI" not in m.group(2).upper():
            continue
        rnd = m.group(1)
        warped = arr[i]
        cov = warped > 0
        sel = tissue & cov
        r = (np.corrcoef(morph[sel].ravel(), warped[sel].ravel())[0, 1]
             if sel.sum() > 1000 else float("nan"))
        print(f"  {rnd} DAPI vs morphology DAPI: r = {r:.3f} "
              f"(coverage {cov.mean() * 100:.0f}% of canvas)")

        rgb = np.zeros(morph.shape + (3,), np.float32)
        rgb[..., 0] = norm(morph)          # magenta = morphology
        rgb[..., 2] = norm(morph)
        rgb[..., 1] = norm(warped)         # green = warped round
        img = Image.fromarray((rgb * 255).astype(np.uint8))
        img.thumbnail((2000, 2000))
        out = os.path.join(QC_DIR, f"{name}_{rnd}.png")
        img.save(out)
        print(f"    overlay -> {out}")


if __name__ == "__main__":
    os.makedirs(QC_DIR, exist_ok=True)
    for p in sys.argv[1:]:
        qc_one(p)
