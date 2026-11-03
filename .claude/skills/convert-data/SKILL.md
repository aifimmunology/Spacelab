---
name: convert-data
description: Take a user from raw spatial data to a working tissue in the SpaceLab app — pick the right conversion route for what they have (Xenium run, Xenium + post-Xenium imaging, CellDIVE, already-converted output, or an unsupported platform), run the conversion, validate the result against the app's on-disk contract with check_app_ready.py, and serve it. Use when someone asks how to get their data into the app, wants their Xenium/H&E/CellDIVE data converted, has a converted directory that will not load or shows no cells/transcripts/image, or asks what format the app needs.
---

# Get data into the SpaceLab app

The app reads exactly one thing: a `*_app_ready` directory of OME-Zarr tissues plus a
`tissue-set-manifest.json`. Everything here is about producing that directory and
proving it is correct **before** someone waits on a 40-minute conversion and a blank
loading screen.

Work in this order: **route → environment → convert → validate → view**. Do not skip
validation; the app fails silently in the ways that matter (cells that never render,
an image that hangs the loading screen) and `check_app_ready.py` names the file.

## 1. Route

Ask what they have, or look. Identify inputs by **format facts**, never by what a
filename suggests — a directory holding `experiment.xenium` is a Xenium run; a `.csv`
whose contents are a 3×3 affine ending in `0,0,1` is an alignment matrix.

| What they have | Route |
| --- | --- |
| Xenium run (classic `outs`, or an all-`.zarr.zip` bundle from XOA 4.0+) | `batch_pipeline/convert_tissue.py --jobs` — §3 |
| Xenium run **+** post-Xenium imaging (H&E, IF rounds, brightfield) | same, with `rounds` in the config — §3 |
| Several Xenium runs, one cohort `.h5ad` | same, one config listing every tissue — §3 |
| CellDIVE (an Aperio `.afi` + single-channel OME-TIFFs) | `data/prep_cell_dive_data.py` — §4 |
| A `*_app_ready` directory that already exists | nothing to convert — validate (§5) and serve (§6) |
| Only a merged image, no segmentation | `merge_post_xenium.py --out <uuid>-spatial-viz.zarr` gives an image-only tissue; the app shows it with no cells |
| Visium, MERFISH, CosMx, a SpatialData `.zarr`, anything else | **No converter exists.** Say so plainly — §7 |

If the answer is not obvious from the tree, ask. A wrong route wastes hours.

## 2. Environment

Conversion needs `scanpy`, `pyarrow`, `h5py`, `zarr` **v2**, `tifffile`, `cv2`, `scipy`.
The repo `.venv` is the pytest/ruff env and is missing `scanpy`, `pyarrow` and `cv2`, so
conversion cannot run there. Use conda base, or the container in `data/Dockerfile`.

```bash
python -c "import scanpy, pyarrow, h5py, zarr, tifffile, cv2, scipy; print(zarr.__version__)"
```

Must print a **2.x** zarr. zarr 3 writes `zarr.json` metadata that neither in-browser
reader (viv, zarrita) can open, so a conversion run under it produces a directory that
looks finished and loads nothing.

`bioformats2raw` is needed **only** for the CellDIVE route (§4); the Xenium route writes
the OME-Zarr directly and does not need it.

## 3. Xenium route

### 3a. Build the config

`--jobs <config.json>` is the only way in, and nothing is inferred from filenames. Use
the **`spatial-config` skill** to produce that file — it asks the user for an `ls -R` of their data
(never read their data unless they grant access), asks follow-ups for what the listing cannot show, proposes each
pairing (which image belongs to which run, which matrix to which image), and has the
user confirm before writing. Do not hand-write a config without showing the user every
pairing you chose and why.

Minimum viable config:

```json
{"tissues": [{"tissue_id": "TIS02790-001", "xenium_dir": "staging/TIS02790-001"}]}
```

The full key reference — shared defaults, `rounds`, `matrices`/`matrix`, `invert`,
per-tissue overrides and `null` opt-outs — is in README.md under
["Converting data"](../../../README.md#converting-data-convert_tissuepy---jobs). Three
rules that cause most failures:

- **`tissue_id` must equal that tissue's value in the AnnData `obs['sample']` column.**
  That string is how prep splits a cohort `.h5ad`. Get it wrong and the tissue converts
  with no annotations.
- **A round with no `matrices` is taken as already on the morphology grid.** A round
  whose matrix you simply could not find looks identical in the config and converts
  silently — just misregistered. Always ask which one it is.
- **`invert` is for brightfield overlays only.** On a true-colour H&E it inverts all
  three bands and gives a colour negative with green nuclei.

### 3b. Dry run, then convert

```bash
python batch_pipeline/convert_tissue.py --jobs config.json -o ~/data/cohort --dry-run
python batch_pipeline/convert_tissue.py --jobs config.json -o ~/data/cohort
```

The dry run resolves inheritance and prints one line per tissue with its rounds,
converting nothing. Confirm the tissue count and the rounds match what the user
described before the real run.

The real run is **long** (tens of minutes per tissue; the warp and the pyramid dominate).
Run it in the background and report progress rather than blocking. It writes:

| Path | What |
| --- | --- |
| `<output>_app_ready/` | the directory the app mounts — one `<uuid>-spatial-viz.zarr` per tissue + `tissue-set-manifest.json` |
| `<output>_logs/<tissue_id>.log` | per-tissue log — **the first place to look on a failure** |
| `<output>_state.json` | per-tissue status; `done` tissues are skipped on re-run |
| `<output>_shims/` | classic-layout shim, only for all-`.zarr.zip` input |

Resumable by design: re-running picks up where it stopped. `--force` redoes finished
tissues, `--tissues ID...` does a subset, `--skip-image` redoes cells/transcripts only.

A tissue that fails is recorded as `failed` and the run **continues** to the next one —
at the end, check the summary line, not just the exit code, and read the log of anything
that failed.

## 4. CellDIVE route

```bash
python data/prep_cell_dive_data.py --afi <run>.afi --output-dir <out>
```

Channel order and names come from the `.afi` `<ImageList>`; `<Path>` entries resolve
relative to the `.afi`'s own directory. This route needs `bioformats2raw` on PATH.
The result is an **image-only** tissue: no cells, no transcripts, no `gene_panel.json`.
That is expected, and the validator reports it as warnings rather than errors.

## 5. Validate

```bash
python .claude/skills/convert-data/check_app_ready.py <output>_app_ready
```

Stdlib only (runs in any Python, including the repo `.venv`), reads metadata rather than
arrays, so it is fast on a 1M-cell tissue. Exit 1 on any ERROR.

It checks what the loaders actually require: the manifest keys match the directories on
disk, the image pyramid is 5-D `[1, C, 1, H, W]` zarr **v2** with one `omero` channel per
C, polygon vertices divide evenly by `polygon_offset`, every obs column offered in the
dropdown exists and has one value per drawn cell, `X` is (cells × `X_gene_names`),
`transcripts/positions/.zattrs` exists (it is fetched as a literal URL), every gene has
both positions and q_scores, the density CSR `indptr` is `n_genes*rows + 1`, and — the
classic conversion trap — that polygon and transcript coordinates are in **microns**, not
pixels, by decoding one chunk and comparing against the image extent.

Findings are split deliberately:

- **ERROR** — the app loads wrong or not at all. Fix before serving.
- **WARN** — the app loads; something is missing. "No cells/" on a CellDIVE tissue is
  correct. "No transcripts/" is correct for a run with no `transcripts.parquet`.
  A `number_cells` that exceeds the drawn count means prep dropped cells absent from the
  labels CSV; only the Data info tab count is affected.

Report the findings to the user rather than just the exit code — each warning is a
feature they will notice missing later.

## 6. View it

```bash
DATA_DIR=<output>_app_ready bun run dev     # hot-reload dev server, localhost:3000
```

For the production path (what actually ships), use the **`build` skill** — Docker image
plus the same directory mounted at `/spatial_data_dir`. Remote data instead of a local
mount: serve the directory with `npx serve --cors -l 8080` and paste the URL into the
app's cloud icon.

Then tune presentation by hand-editing `tissue-set-manifest.json` — `majorLabel`,
`description`, `filterableMetadata`, `sampleInfo`, `channels` contrast, `obsColumnsToKeep`,
`customColors`. Every field is optional and a bad edit only affects that one thing;
see ["Customizing the tissue manifest"](../../../README.md#customizing-the-tissue-manifest).
**Re-running the pipeline regenerates `channels`**, so manual contrast edits are lost on
reprocessing — tell the user that before they spend an hour on sliders.

## 7. Unsupported platforms

There is no converter for Visium, MERFISH, CosMx, or a generic SpatialData store. Say
that plainly instead of improvising one — then give them the real options:

1. **The target format is documented**: `tests/fixtures/FIXTURE_CONTRACT.md` is the
   on-disk contract, derived from the loaders. `tests/fixtures/generate_fixture.py` is a
   complete, working writer for it (~10 MB of synthetic output) — the reference to copy
   when writing a new converter.
2. **Write against the contract, validate with `check_app_ready.py`** (§5), which was
   built for exactly this: it tells an author of a new writer which invariant they broke.
3. Non-negotiables for any writer: zarr **v2** only; compressor `zlib`/`gzip`/`blosc`/none;
   image 5-D `[1, C, 1, H, W]`; polygons and transcript positions in **microns** while the
   image is in pixels (0.2125 µm/px, hardcoded app-side); `transcripts/positions/.zattrs`
   must literally exist; transcript `q_scores` below 30 are dropped by the default filter.

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| `unknown top-level key(s)` | Only `tissues`, `anndata`, `cell_labels`, `description` (and `cell_levels`, accepted but ignored) are legal at the top level, and JSON takes no comments. |
| `prep wrote no manifest entry for <id>` | prep failed earlier, or `tissue_id` does not match the AnnData `sample` value. Read `<output>_logs/<id>.log`. |
| App stuck on the loading screen | The image is missing or unreadable — it is the one hard requirement. Run the validator. |
| Tissue card exists, canvas empty | Coordinate units (pixels written where microns are expected), or polygon vertices truncated. The validator catches both. |
| No transcripts layer | The run had no `transcripts.parquet`. Expected, not a failure. |
| Cell annotations flat / missing | Annotation columns come from `cell_labels` or the AnnData obs. Grouping them into a hierarchy is the manifest's `cellTypeHierarchy`. |
| Fewer cells than the run has | Cells absent from the labels CSV are dropped by prep. |
| Image is offset from the cells | A round that needed an alignment matrix was converted without one. |
| H&E looks like a colour negative | `invert: true` on an RGB round. Remove it. |
| Nothing happens on re-run | Those tissues are `done` in `<output>_state.json`. Use `--force`. |
| Only 6 channels show | `MAX_ACTIVE_CHANNELS` is 6 — a true-colour H&E round leaves room for three markers. |
| Loads locally, not from a URL | The remote host needs CORS (`npx serve --cors`). |
