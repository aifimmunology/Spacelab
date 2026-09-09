# Troubleshooting

Ordered by where the failure happens. Each entry: what you see → why → what to do.

## Environment

**`ImportError: cannot import name 'cbuffer_sizes' from 'numcodecs.blosc'`** —
`numcodecs >= 0.16` removed it and `zarr` 2.13.6 needs it. Pin
`numcodecs==0.15.1`, or use the Docker image.

**`bioformats2raw failed`** — in order: is it on `PATH` (`command -v
bioformats2raw`); is it inside a conda env with the native blosc lib at
`<env>/lib` (prep points JNA there — a Homebrew/unzip install resolves but then
fails on blosc chunks); is a JDK present; did the JVM run out of memory.

**`bioformats2raw completed but output … not created`** — almost always disk
space. Check free space on the `-o` filesystem.

**`ImportError: libGL.so.1`** (cv2) — install `libgl1` and `libglib2.0-0`, or use
the Docker image.

**Pip tries to build numpy/numcodecs from source** — Python 3.14. The pins have
no cp314 wheels; use Python ≤3.13.

**Container exits with code 137** — the Docker VM ran out of memory during image
conversion. Raise Docker Desktop's memory limit.

**Docker prep run finished but there is no output** — `-o` pointed inside the
container with nothing mounted there. Mount a host directory and write into it.

**Everything is slow on a Mac** — the prep image is `linux/amd64` and runs under
emulation on Apple Silicon. Expected; not a misconfiguration.

## Conversion (`prep_xenium_data.py`)

**`--dirs entry is neither a directory nor a .tar/.tar.gz/.tgz archive`** — only
those three extensions are recognized. Extract manually and pass the directory.

**`Could not derive a tissue ID from '<name>'`** — the name has no
`TIS*`/`CP*`/`TSS*`/`TMA*` token. Pass `-t` explicitly (one ID per `-d` entry).

**`Must provide either --dirs or --manifest argument`** — no input mode given.

**`No OME-TIFF image found`** warning, then a tissue that never finishes loading
in the app — no `morphology_focus/*.ome.tif` in the run directory. Pass `-i
/path/to/image.ome.tif`, or `--skip-tiff-processing` only if a converted image is
already in place. The image is hard-required by the app.

**Cells have no annotations / no hierarchy** — the `--anndata` split keys on
`obs['sample']`, whose values must equal the tissue IDs. Check
`adata.obs['sample'].unique()` against `-t` / the derived IDs. For hierarchies,
every `--cell-levels` name must exist as an obs/label column (the batch pipeline
hardcodes `label_L1 label_L2 label_L3`).

**Re-running is slower than expected / re-extracts everything** — `-d` archives
are re-extracted on every run. Pass the extracted directory instead once you have
it.

**Hand-tuned channel contrast disappeared** — prep regenerates the manifest's
`channels` array. Re-apply contrast edits after the final conversion run.

## Batch pipeline

**`processing_manifest.json missing; run batch_pipeline/build_manifest.py …`** —
you are not in the data root, or `--data-root` is wrong.

**Prep fails immediately for every tissue** — `--anndata` was omitted;
`run_pipeline.py` forwards it to prep as `-a`. Pass it.

**`not enough disk: N GB free, want M GB`** — a tissue needs ~40 GB plus twice
its tar size. Free space or move the data root.

**`prep finished but wrote no manifest entry`** — prep did not write an entry
whose `majorLabel` matches the tissue ID. Read `logs/<TIS>.log` from the bottom;
the real error is there.

**`no cells store in <uuid>-spatial-viz.zarr`** — the extracted run had no
`cells.zarr.zip`. Check the tar contents; a truncated GCS copy does this too.

**A tissue is stuck at `status: running`** — the pipeline was killed mid-tissue.
Just re-run; staging is re-extracted. Nothing to clean up by hand.

**A previously-processed tissue vanished from the manifest** — the master
manifest is seeded from `data_app_ready/tissue-set-manifest.json` on a fresh
state file. Deleting either loses history. Rebuild with
`prep_xenium_data.py --manifest data_app_ready`.

**Two cards for the same tissue** — two zarrs with the same `majorLabel`. The
pipeline supersedes on re-run; if the manifest was hand-edited, remove the stale
key and its directory, then re-validate.

**Post-Xenium round looks shifted** — run `qc_alignment.py` on the merged tif
(needs `--keep-merged`) and check `build_manifest.py`'s scale warnings for that
round. Low Pearson r means the alignment matrix is wrong or belongs to another
piece of the tissue.

## App shows the wrong thing

Run the validator first:
`python3 <repo>/.claude/skills/convert-and-deploy/scripts/validate_app_ready.py <dir>`.

**Stuck on the loading screen** — no loadable image pyramid (`0/` missing,
zarr v3, wrong dimensionality). The image is the one hard requirement.

**A card appears but fails to load** — manifest key with no matching
`<key>-spatial-viz.zarr` directory.

**A tissue is missing entirely** — a zarr directory with no manifest key. Add it,
or regenerate with `prep_xenium_data.py --manifest <dir>`.

**Data info tab throws** — `cells/.zattrs.number_cells` or
`transcripts/.zattrs.number_genes` / `number_rnas` missing.

**The Data info cell count is higher than the number of cells drawn** — cosmetic.
`number_cells` is copied verbatim from the source Xenium `cells.zarr`, so cells
that were dropped for having no label still count. The polygons and obs arrays
are the truth; the validator reports both numbers.

**Cell polygons wrong or absent** — `uns/polygon_vertices` length must equal
`number_cells × polygon_offset` (floats, i.e. 2 × vertices per cell).

**Transcripts don't render** — `positions/<i>` must be 2-D `(N, 2)` float32; a
flat 1-D array breaks the worker. Also check `q_scores` — the default quality
threshold drops anything below 30.

**Channel contrast ignored** — the manifest's `channels` entries are matched to
omero channels **by label**. A renamed channel silently falls back.

**Custom colors ignored** — RGB triples must be integers 0–255, gradients need
≥2 stops, and the key must match the obs column name exactly. Malformed values
fall back individually.

**Annotation dropdown missing a column** — `obsColumnsToKeep` is an allowlist;
remove the field to show everything.

**App runs but there are zero tissues** — `DATA_DIR` points at the `-o` base
instead of `<base>_app_ready`, or the mount is missing. Check
`curl -s localhost:3000/tissue-set-manifest.json`.

**Server exits at startup with a `DATA_DIR is not set` message** — set it;
`server.js` fails fast on purpose.

**`docker run` can't bind port 3000** — an old container is still up:
`docker ps` → `docker stop <id>`.

