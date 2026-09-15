#!/usr/bin/env python3
"""Rewrite a new-style all-.zarr.zip Xenium bundle into the classic layout that
prep_xenium_data.py reads: transcripts.parquet, cell_feature_matrix.h5 and
analysis/clustering/*/clusters.csv. Big inputs are symlinked, not copied, and
outputs that already exist are kept, so re-runs are cheap.

Newer Xenium software (XOA >= 3.0 with zarr output) ships cells,
cell_feature_matrix, transcripts and analysis only as .zarr.zip archives.
convert_tissue.py calls this automatically when it sees such a bundle; it can
also be run by hand:

  python make_classic_inputs.py --xenium-dir <bundle> --out <classic_dir>
"""

import argparse
import os
import sys
import time

import h5py
import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq
import zarr

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from xenium_utils import encode_int_to_cell_id  # noqa: E402

# scanpy's read_10x_h5 defaults to gex_only=True, keeping only features whose
# feature_type is exactly 'Gene Expression'. Map 10x's zarr-side type names to
# the .h5 spellings so genes survive that filter and controls/protein features
# are correctly excluded from the per-cell matrix.
FTYPE = {
    'gene': 'Gene Expression',
    'protein': 'Antibody Capture',
    'negative_control_probe': 'Negative Control Probe',
    'negative_control_codeword': 'Negative Control Codeword',
    'unassigned_codeword': 'Unassigned Codeword',
    'deprecated_codeword': 'Deprecated Codeword',
    'aggregate_gene': 'Aggregate Gene',
}

# Inputs prep reads as-is; morphology_focus is also what merge_post_xenium.py
# reads, so a shim dir stands in for the bundle everywhere downstream.
PASSTHROUGH = ('cells.zarr.zip', 'transcripts.zarr.zip', 'gene_panel.json',
               'experiment.xenium', 'morphology_focus')


def is_new_style(xenium_dir):
    """True when the bundle needs this shim: zarr.zip archives present and the
    classic files prep reads absent."""
    has_zip = all(os.path.exists(os.path.join(xenium_dir, f)) for f in
                  ('cells.zarr.zip', 'cell_feature_matrix.zarr.zip',
                   'transcripts.zarr.zip'))
    has_classic = (os.path.exists(os.path.join(xenium_dir, 'transcripts.parquet'))
                   and os.path.exists(
                       os.path.join(xenium_dir, 'cell_feature_matrix.h5')))
    return has_zip and not has_classic


def build(src, dst, log=print):
    """Build the classic layout for bundle `src` in directory `dst`."""
    t0 = time.time()

    def stamp(m):
        log(f'[{time.time() - t0:6.1f}s] {m}')

    src = os.path.abspath(src)
    dst = os.path.abspath(dst)
    os.makedirs(dst, exist_ok=True)

    # ---- symlink the inputs prep and merge read directly -------------------
    for name in PASSTHROUGH:
        target = os.path.join(src, name)
        link = os.path.join(dst, name)
        if os.path.exists(target) and not os.path.lexists(link):
            os.symlink(target, link)
    stamp(f'symlinked inputs into {dst}')

    # ---- barcodes (shared by cfm + analysis) -------------------------------
    zc = zarr.open(os.path.join(src, 'cells.zarr.zip'), mode='r')
    cell_id = zc['cell_id'][:]
    barcodes = np.array([encode_int_to_cell_id(int(a), str(int(b)))
                         for a, b in cell_id])
    stamp(f'built {len(barcodes)} barcodes (first: {barcodes[0]})')

    # ---- cell_feature_matrix.h5 (10x v3 format, cells x features) ----------
    cfm_path = os.path.join(dst, 'cell_feature_matrix.h5')
    if not os.path.exists(cfm_path):
        zf = zarr.open(os.path.join(src, 'cell_feature_matrix.zarr.zip'),
                       mode='r')['cell_features']
        attrs = zf.attrs
        names = list(attrs['feature_keys'])
        ids = list(attrs['feature_ids'])
        raw_ftypes = list(attrs['feature_types'])
        unknown = set(raw_ftypes) - set(FTYPE)
        if unknown:
            raise SystemExit(f'unmapped feature_types: {sorted(unknown)}')
        ftypes = [FTYPE[t] for t in raw_ftypes]
        # csc/* is cell-major (indptr over cells) -> CSR of a cells x features
        # matrix. 10x .h5 stores CSC of a features x cells matrix, which is the
        # same buffers.
        data = zf['csc/data'][:].astype(np.int32)
        indices = zf['csc/indices'][:].astype(np.int64)
        indptr = zf['csc/indptr'][:].astype(np.int64)
        stamp(f'cfm: {len(names)} features x {len(barcodes)} cells, '
              f'{len(data)} nonzeros')
        with h5py.File(cfm_path, 'w') as h:
            m = h.create_group('matrix')
            m.create_dataset('data', data=data, compression='gzip',
                             compression_opts=1)
            m.create_dataset('indices', data=indices, compression='gzip',
                             compression_opts=1)
            m.create_dataset('indptr', data=indptr, compression='gzip',
                             compression_opts=1)
            m.create_dataset('shape', data=np.array(
                [len(names), len(barcodes)], dtype=np.int32))
            m.create_dataset('barcodes',
                             data=np.array([b.encode() for b in barcodes]))
            f = m.create_group('features')
            f.create_dataset('id',
                             data=np.array([str(i).encode() for i in ids]))
            f.create_dataset('name',
                             data=np.array([str(n).encode() for n in names]))
            f.create_dataset('feature_type',
                             data=np.array([str(t).encode() for t in ftypes]))
            # genome is required by the 10x v3 schema but unused downstream
            f.create_dataset('genome', data=np.array([b'unknown'] * len(names)))
            f.create_dataset('_all_tag_keys', data=np.array([b'genome']))
            h.attrs['chemistry_description'] = np.bytes_('Xenium')
            h.attrs['filetype'] = np.bytes_('matrix')
            h.attrs['version'] = np.int64(2)
            h.attrs['software_version'] = np.bytes_('xenium-from-zarr')
        stamp(f'wrote {cfm_path} ({os.path.getsize(cfm_path) / 2**20:.0f} MB)')
    else:
        stamp('cell_feature_matrix.h5 exists, skipping')

    # ---- analysis/clustering/*/clusters.csv --------------------------------
    adir = os.path.join(dst, 'analysis')
    apath = os.path.join(src, 'analysis.zarr.zip')
    if os.path.exists(apath):
        za = zarr.open(apath, mode='r')['cell_groups']
        gnames = list(za.attrs['grouping_names'])
        group_names = list(za.attrs['group_names'])
        for gi, gname in enumerate(gnames):
            out = os.path.join(adir, 'clustering', gname)
            os.makedirs(out, exist_ok=True)
            csv = os.path.join(out, 'clusters.csv')
            if os.path.exists(csv):
                continue
            grp = za[str(gi)]
            indices, indptr = grp['indices'][:], grp['indptr'][:]
            lab = np.full(len(barcodes), '', dtype=object)
            for c in range(len(indptr) - 1):
                lab[indices[indptr[c]:indptr[c + 1]]] = group_names[gi][c]
            keep = lab != ''
            pd.DataFrame({'Barcode': barcodes[keep],
                          'Cluster': lab[keep]}).to_csv(csv, index=False)
        stamp(f'wrote {len(gnames)} clusterings under {adir}/clustering')
    else:
        stamp('no analysis.zarr.zip; skipping clusterings')

    # ---- transcripts.parquet ------------------------------------------------
    tp = os.path.join(dst, 'transcripts.parquet')
    if not os.path.exists(tp):
        zt = zarr.open(os.path.join(src, 'transcripts.zarr.zip'), mode='r')
        gene_names = list(zt.attrs['gene_names'])
        grids = zt['grids/0']
        keys = sorted(grids.group_keys())
        xs, ys, qs, gs = [], [], [], []
        for n, k in enumerate(keys):
            t = grids[k]
            loc = t['location'][:]
            valid = t['valid'][:].ravel().astype(bool)
            # gene_identity is 1-based in the zarr
            gid = t['gene_identity'][:].ravel().astype(np.int32) - 1
            qv = t['quality_score'][:].ravel().astype(np.float32)
            ok = valid & (gid >= 0) & (gid < len(gene_names))
            xs.append(loc[ok, 0].astype(np.float32))
            ys.append(loc[ok, 1].astype(np.float32))
            qs.append(qv[ok])
            gs.append(gid[ok].astype(np.int32))
            if (n + 1) % 200 == 0:
                stamp(f'  transcripts tile {n + 1}/{len(keys)}')
        x = np.concatenate(xs)
        y = np.concatenate(ys)
        q = np.concatenate(qs)
        g = np.concatenate(gs)
        del xs, ys, qs, gs
        stamp(f'collected {len(x):,} transcripts')
        tbl = pa.table({
            'feature_name': pa.DictionaryArray.from_arrays(
                pa.array(g, type=pa.int32()),
                pa.array(gene_names, type=pa.string())),
            'x_location': pa.array(x),
            'y_location': pa.array(y),
            'qv': pa.array(q),
        })
        pq.write_table(tbl, tp, compression='zstd')
        stamp(f'wrote {tp} ({os.path.getsize(tp) / 2**30:.2f} GB)')
    else:
        stamp('transcripts.parquet exists, skipping')
    stamp('DONE')
    return dst


def main():
    ap = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--xenium-dir", required=True,
                    help="new-style Xenium bundle (all .zarr.zip)")
    ap.add_argument("--out", required=True,
                    help="directory to build the classic layout in")
    a = ap.parse_args()
    if not is_new_style(a.xenium_dir):
        print(f"{a.xenium_dir} already has the classic layout (or is not a "
              f"zarr.zip bundle); nothing to do")
        return
    build(a.xenium_dir, a.out)


if __name__ == "__main__":
    main()
