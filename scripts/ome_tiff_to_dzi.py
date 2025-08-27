# conda install -c conda-forge libvips pyvips
# python ./ome_to_dzi.py /home/workspace/TIS02785-002/morphology_focus_0000.ome.tif  /home/workspace/TIS02785-002/morphology_focus_0000

import argparse
import tifffile
import imageio.v3 as iio
import pyvips
import os
import numpy as np

print(pyvips.__version__)

def normalize(arr):
    """normalize array and clip to avoid overexposure."""
    p_low, p_high = np.percentile(arr, [1, 99])
    arr = np.clip(arr, p_low, p_high)
    arr = ((arr - p_low) / (p_high - p_low) * 255).astype(np.uint8)
    return arr

def extract_plane(ome_path, z=0, c=0, t=0, tmp_path="__temp_slice.tif"):
    with tifffile.TiffFile(ome_path) as tif:
        series = tif.series[0]
        axes = series.axes  # e.g., "TCZYX"
        shape = series.shape
        idx_map = {"T": t, "C": c, "Z": z}
        
        # compute flat index from multi-dimensional indices
        idx = 0
        multiplier = 1
        for dim_size, ax in zip(reversed(shape), reversed(axes)):
            value = idx_map.get(ax, 0)
            idx += value * multiplier
            multiplier *= dim_size
        
        img = series.pages[idx].asarray()
        img = normalize(img)
        iio.imwrite(tmp_path, img)
        return tmp_path



def convert_to_dzi(tif_path, output_basename):
    image = pyvips.Image.new_from_file(tif_path, access='sequential')
    image.dzsave(output_basename, tile_size=256, overlap=1, suffix='.jpg', depth='onetile')

def main():
    parser = argparse.ArgumentParser(description="Convert OME-TIFF to DZI format.")
    parser.add_argument("input", help="Path to OME-TIFF file")
    parser.add_argument("output", help="Output base name (no extension)")
    parser.add_argument("--z", type=int, default=0, help="Z index (default: 0)")
    parser.add_argument("--c", type=int, default=0, help="C index (default: 0)")
    parser.add_argument("--t", type=int, default=0, help="T index (default: 0)")

    args = parser.parse_args()

    print(f"Extracting plane Z={args.z}, C={args.c}, T={args.t}...")
    slice_path = extract_plane(args.input, args.z, args.c, args.t)

    print(f"Converting to DZI: {args.output}.dzi ...")
    convert_to_dzi(slice_path, args.output)

    os.remove(slice_path)
    print("Done.")

if __name__ == "__main__":
    main()
