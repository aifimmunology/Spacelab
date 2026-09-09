# Batch pipeline reference — `batch_pipeline/`

Built for a whole Xenium tissue set (the 41-tissue LN_Aging run): tars on a
mounted data volume, one combined AnnData, optional post-Xenium imaging rounds to
align and merge, resumable across days. Needs a real Python environment with
`bioformats2raw` (see `environments.md`) — the prep Docker image does **not**
contain the batch pipeline.

For a handful of local run directories, don't use this; call
`data/prep_xenium_data.py -d` directly (see `convert.md`).

## Data root

Everything lives under one **data root** — the current directory by default,
`--data-root` otherwise. Run from the data root; the scripts are referenced by
absolute path out of the repo.

```
data_root/
├── adata_*.h5ad                 # combined AnnData; obs['sample'] == tissue IDs
├── batch-ledger.csv             # tissue ID -> Xenium tar path + subject metadata
├── ome_tif/                     # post-Xenium round OME-TIFFs           (optional)
├── alignment_matix/             # Xenium Explorer alignment matrices    (optional)
├── processing_manifest.json     # written by build_manifest.py (step 1)
├── pipeline_state.json          # resume state (written by run_pipeline.py)
├── staging/ merged_tifs/ logs/  # scratch + per-tissue logs (pipeline-managed)
└── data_app_ready/              # final per-tissue zarrs + tissue-set-manifest.json
```

The app-ready path is fixed: prep runs with `-o <root>/data`, so output lands in
`<root>/data_app_ready/`.

### Batch ledger format

`batch-ledger.csv` maps each tissue to its Xenium tar and optionally carries
subject-level metadata. The pipeline reads these columns:

| Column | Description |
|---|---|
| tissue ID | matches `obs['sample']` values in the combined h5ad; used as the row key |
| `tar_path` | absolute path to the tissue's Xenium `.tar` on the mounted volume |
| `file.batchID` | batch grouping label (optional; used for de-duplication: newest upload wins) |
| `subject.biologicalSex` | folded into `filterableMetadata` on each tissue card (optional) |
| `sample.customData[0].data.ageAtCollection` | folded into `filterableMetadata` (optional) |

Omit optional columns if you don't have them — `run_pipeline.py` checks before
reading and skips gracefully.

## Step 1 — `build_manifest.py`

Joins h5ad samples ↔ ledger tars ↔ imaging rounds ↔ alignment matrices, writes
`processing_manifest.json`, and prints a validation report. Read the report: it
lists tissues with no tar (cannot be processed), rounds with a TIFF but no
matrix (excluded), and matrices with no TIFF (ignored).

```bash
python <repo>/batch_pipeline/build_manifest.py \
  --anndata adata_06112026.h5ad \
  --ledger batch-ledger.csv \
  --gcs-base /path/to/data/LN_Aging \
  --additional-imaging ome_tif/ \
  --alignment-matrix alignment_matix/ \
  --output processing_manifest.json
```

| Flag | Description |
|---|---|
| `--anndata` | Combined `.h5ad` (required). Its `obs['sample']` values define the tissue set. |
| `--ledger` | Ledger CSV (required). Newest entry wins on duplicate tissues. |
| `--gcs-base` | Base directory holding the tars (required), e.g. `/path/to/data/<PROJECT>`. |
| `--additional-imaging` | Directory of post-Xenium round OME-TIFFs. Omit when there is no post-Xenium imaging. |
| `--alignment-matrix` | Directory of Xenium Explorer alignment matrices. Omit likewise. |
| `--output` | Manifest path (default `processing_manifest.json`). |
| `--tif-regex` | Override the round-TIFF filename pattern. Must capture tissue ID (group 1) and round number (group 2) and expose named groups `variant` and `copy`. |
| `--ch-regex` | Pattern for morphology-channel re-uploads to skip. |
| `--xenium-pixel-um` | Xenium morphology pixel size, default `0.2125` µm/px — denominator of the expected matrix scale. |
| `--matrix-scale-tol` | Allowed relative deviation of matrix scale from the pixel-size ratio (default `0.05`). |

Each matrix is scale-checked against the ratio between the round TIFF's
`PhysicalSizeX` and `--xenium-pixel-um`. A round whose TIFF has no
`PhysicalSizeX` is still emitted, with a warning that the check was skipped.
Exit code is nonzero when some h5ad sample got no manifest entry.

Manifest shape:

```json
{"tissues": {"TIS…": {"tar_path": "...", "tar_bytes": 0, "file_id": "...",
                      "rounds": [{"name": "T1", "tif": "...", "matrices": ["..."]}]}},
 "warnings": ["..."]}
```

## Step 2 — `run_pipeline.py`

```bash
python <repo>/batch_pipeline/run_pipeline.py --dry-run                  # always first
python <repo>/batch_pipeline/run_pipeline.py --anndata adata_06112026.h5ad
```

Pass `--anndata` — it is forwarded to prep as `-a` and the run breaks without
it, despite being an optional-looking flag.

Per tissue, in order:

1. untar into `staging/<TIS>/` (streamed; an already-extracted staging dir
   containing `experiment.xenium` is reused)
2. if the tissue has rounds → `merge_post_xenium.py` → `merged_tifs/<TIS>_merged.ome.tif`
   (reused if it already exists)
3. `data/prep_xenium_data.py -d staging/<TIS> -t <TIS> -a <h5ad> -o <root>/data
   --cell-levels label_L1 label_L2 label_L3` (plus `-i <merged tif>` when rounds exist)
4. fold the single-tissue manifest prep just wrote into the master
   `data_app_ready/tissue-set-manifest.json`, adding ledger subject metadata
5. delete staging + merged tif, record state

The `--cell-levels` names are **hardcoded to `label_L1 label_L2 label_L3`**: the
combined h5ad obs must carry those columns, or the hierarchy is empty.

Step 4 supersedes an older zarr with the same `majorLabel`: re-processing a
tissue deletes its previous `<uuid>-spatial-viz.zarr` and manifest entry. That is
intended — it prevents duplicate cards — but it means a re-run is destructive to
the earlier copy of that tissue.

| Flag | Description |
|---|---|
| `--data-root <dir>` | Data root (default: cwd). |
| `--anndata <h5ad>` | Combined AnnData passed to prep. Effectively required. |
| `--tissues TIS…` | Only these tissue IDs (must exist in the manifest). |
| `--dry-run` | List pending tissues with size and rounds; process nothing. |
| `--force` | Re-run tissues already marked `done`. |
| `--keep-staging` | Keep `staging/<TIS>/` after prep (and on failure) for post-mortems. |
| `--keep-merged` | Keep `merged_tifs/*.ome.tif` (needed for `qc_alignment.py`). |
| `--merge-level <n>` | Pyramid level for the post-Xenium merge (0 = full resolution). |

**Disk**: a tissue refuses to start unless the data root has ~40 GB free plus
twice the tar size. Tars run 20–100 GB, so a full set needs hundreds of GB of
headroom. Check free space before starting.

**Time**: tens of minutes to a few hours per tissue. Start in the background,
redirect to a log, and poll:

```bash
python3 <repo>/.claude/skills/convert-and-deploy/scripts/pipeline_status.py --data-root .
```

## Resume and state

`pipeline_state.json`:

```json
{"tissues": {"TIS…": {"status": "done|failed|running", "started": "...",
                      "finished": "...", "uuid": "...", "minutes": 0,
                      "error": "..."}},
 "manifest": {"<uuid>": {…}}}
```

- `done` tissues are skipped on re-run; a failure records `error` and does not
  stop the rest of the run.
- Re-run the same command to pick up where it stopped. Use `--tissues` to retry
  just the failures.
- A `running` status with no live process means the pipeline was killed
  mid-tissue; re-running that tissue is safe (staging is re-extracted).
- `state["manifest"]` is the master manifest. On a fresh state file it is seeded
  from whatever `data_app_ready/tissue-set-manifest.json` already contains, so
  don't delete that file to "start clean" — you lose previously processed
  tissues from the manifest.

Never use `--force` on a whole set to clear one bad tissue. Name it with
`--tissues`.

## Alignment QC

Post-Xenium merges are the most common source of visually wrong output. Spot
check with `--keep-merged`, then:

```bash
python <repo>/batch_pipeline/qc_alignment.py merged_tifs/<TIS>_merged.ome.tif
```

Prints a DAPI-vs-DAPI Pearson r per round (same nuclei ⇒ good alignment means
high correlation) and writes overlay PNGs to `qc/` in the current directory
(morphology DAPI magenta, round DAPI green; aligned tissue goes white-ish).

`merge_post_xenium.py` can also be run standalone:

```bash
python <repo>/batch_pipeline/merge_post_xenium.py \
  --xenium-dir staging/<TIS> \
  --round T1=/path/T1.ome.tif=/path/T1_matrix.csv \
  --round T2=/path/T2.ome.tif=/path/T2a.csv,/path/T2b.csv \
  --out merged_tifs/<TIS>_merged.ome.tif [--level 4] [--workers N] [--tmpdir DIR]
```

A round may carry several matrices (tissue aligned in pieces): the image is
warped once per matrix and composited with a per-pixel maximum. `--level 4` is a
fast low-resolution preview for checking alignment before committing to a
full-resolution merge.
