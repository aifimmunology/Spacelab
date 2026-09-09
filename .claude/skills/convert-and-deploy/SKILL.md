---
name: convert-and-deploy
description: Convert spatial data (Xenium, Atera, CellDIVE) into the app-ready OME-Zarr format and run the app locally in Docker. Covers single-tissue runs, whole-tissue-set batch runs, running prep in the data/Dockerfile image or an existing Python environment, validating the output, and customizing tissue-set-manifest.json. Use when the user asks to "convert data", "prep data", "run the pipeline", "process a batch of tissues", or "run the app on my data".
---

# Convert data → run the app

Two independent halves. Keep them separate when diagnosing anything:

1. **Convert** raw platform output → an app-ready directory: per-tissue
   `<uuid>-spatial-viz.zarr/` plus one `tissue-set-manifest.json`.
2. **Serve** that directory locally in Docker.

A conversion problem is never fixed by rebuilding the app, and "no tissues on
the landing page" is almost always the data directory, not the app.

## Establish four facts first

Infer what you can from the user's message and the filesystem; ask only what
stays genuinely ambiguous, in one round.

| Fact | Options | Decides |
|---|---|---|
| Platform | Xenium / Atera → `data/prep_xenium_data.py`; CellDIVE → `data/prep_cell_dive_data.py` | which prep script |
| Scale | one or a few inputs vs. a whole tissue set | direct prep call vs. `batch_pipeline/` |
| Where prep runs | Docker prep image · current Python env | Step 1 |

## Step 1 — Choose the conversion environment

Run the checker first; it decides this instead of guessing:

```bash
python3 .claude/skills/convert-and-deploy/scripts/check_prep_env.py    # from the repo root
```

It reports which capabilities the current interpreter has (prep imports,
`bioformats2raw`, batch-pipeline deps, Docker) and prints a recommended mode.
`--json` for machine-readable output.

| Mode | Use when | Can do | Cannot do |
|---|---|---|---|
| **Current env** | the checker marks `xenium_local_current_env` available (a local env built per `references/environments.md`) | everything the checker lists as available | — |
| **Docker prep image** (`data/Dockerfile`) | checker says the env is missing packages or `bioformats2raw` | Xenium/Atera from local dirs or tars | CellDIVE, batch pipeline |

Build and run the prep image (from `data/`, image is amd64-only):

```bash
docker build -t prep-xenium data/
docker run --rm -v /host/data:/data prep-xenium -d /data/<run-dir-or-tar> -o /data/out
```

Args after the image name are forwarded straight to `prep_xenium_data.py`. Mount
host paths for both input and output, or the output dies with the container.

Rules for this step:

- **Never `pip install` or `conda install` into the user's environment to patch a
  missing package.** Offer the Docker image instead. Install only if the user
  explicitly asks, and then follow the pins in `references/environments.md` —
  several are load-bearing (`zarr` 2.x, `numcodecs<0.16`, Python ≤3.13).
- On Apple Silicon the prep image runs under amd64 emulation: correct but
  several times slower. Say so before starting a large run.

## Step 2 — Convert

Canonical single-tissue Xenium/Atera run:

```bash
python data/prep_xenium_data.py -d /path/to/run_or.tar -o /path/to/out
```

`-o` is a **base** path — output lands in `<base>_app_ready/`, and that
directory is what `DATA_DIR` points at. Tissue IDs are derived from the
directory/tar name (`TIS*`/`CP*`/`TSS*`/`TMA*` token) and the gene panel from
inside the run dir, so extra flags are optional; add `-t`, `-g`, `-a`, `-l`,
`-m`, `--cell-levels` as needed. Full flag semantics, multi-tissue rules,
CellDIVE, and manifest-only mode: **`references/convert.md`**.

CellDIVE takes a different script, and its `--output-dir` **is** the app-ready
directory (no `_app_ready` suffix); point it at an existing one to add the tissue
alongside Xenium tissues:

```bash
python data/prep_cell_dive_data.py --afi run.afi --output-dir /path/to/out_app_ready
```

Whole tissue set (tars on a mounted data volume, post-Xenium imaging rounds, resumable):
that is the batch pipeline — **read `references/batch.md` before running it**.
Two-step shape, from the data root:

```bash
python <repo>/batch_pipeline/build_manifest.py --anndata adata.h5ad --ledger batch-ledger.csv \
  --gcs-base /path/to/data/<PROJECT> --output processing_manifest.json
python <repo>/batch_pipeline/run_pipeline.py --dry-run   # always first
python <repo>/batch_pipeline/run_pipeline.py --anndata adata.h5ad
```

Batch runs take tens of minutes to a few hours **per tissue**. Start them in the
background with a log file, then track progress with:

```bash
python3 <repo>/.claude/skills/convert-and-deploy/scripts/pipeline_status.py --data-root /path/to/data_root
```

## Step 3 — Validate before serving

Always validate before serving — it's fast and catches problems early:

```bash
python3 .claude/skills/convert-and-deploy/scripts/validate_app_ready.py /path/to/*_app_ready
```

Stdlib-only; checks the on-disk contract in `tests/fixtures/FIXTURE_CONTRACT.md`
(manifest ↔ zarr pairing, zarr v2, 5-D uint16 image pyramid, cells/transcripts
attrs and array shapes, `gene_panel.json`). Exit 1 on errors. Report ERRORs as
blocking, WARNs as judgment calls (an image-only tissue with no `cells/` is
normal for CellDIVE).

Per-tissue presentation — card heading, description, filter chips, channel
contrast, annotation allowlist, custom colors — is hand-editable in
`tissue-set-manifest.json` after conversion; see the "Customizing the tissue
manifest" section of `README.md`. Re-running prep **overwrites** the generated
`channels` array, so make contrast edits after the final conversion run.

## Step 4 — Serve locally

Use the project's `build` skill — it is the canonical build+run verification.
Equivalent commands from the repo root:

```bash
docker build -t spatial-app .
docker run -e DATA_DIR=/spatial_data_dir -p 3000:3000 \
  -v /path/to/data_app_ready:/spatial_data_dir spatial-app
```

App + data at `http://localhost:3000/`. For iterating on the app itself (not on
data), `DATA_DIR=<app_ready_dir> bun run dev` gives hot reload; the Docker image
is still what ships. Details and the iframe harness: `references/run-local.md`.

## Hard rules

- Long runs (prep on real data, batch runs) go in the background with a log
  file. Never block the session on them; poll with the status script.
- Never re-run a batch without checking `pipeline_state.json` first — `done`
  tissues are skipped by design, and `--force` throws away hours of work.
- Never hand-edit generated `.zarr` contents. The manifest is the supported
  customization surface.
- Report failures with the actual error lines from the tissue's
  `logs/<TIS>.log`, not a paraphrase.
- Don't invent flags. Every flag the scripts accept is documented in
  `references/convert.md` / `references/batch.md`; if something isn't there,
  check `--help` on the script.
- When something fails, look it up in `references/troubleshooting.md` before
  improvising a fix — most of these failures have a known cause.

## Reference map

| File | Contents |
|---|---|
| `references/convert.md` | `prep_xenium_data.py` and `prep_cell_dive_data.py` — every flag, input modes, output layout, manifest-only mode |
| `references/batch.md` | `batch_pipeline/`: data-root layout, `build_manifest.py`, `run_pipeline.py`, resume/state, merge + alignment QC |
| `references/environments.md` | the two environments, load-bearing pins, prep Docker image internals, building a local env |
| `references/run-local.md` | Docker image, dev server, iframe harness, `DATA_DIR` semantics |
| `references/troubleshooting.md` | symptom → cause → fix for the failures that actually happen |
| `scripts/check_prep_env.py` | what the current environment can run |
| `scripts/validate_app_ready.py` | validate an app-ready directory against the data contract |
| `scripts/pipeline_status.py` | batch-run progress, failures with log tails, pending work |
