---
name: spatial-config
description: Build the conversion config JSON that `batch_pipeline/convert_tissue.py --jobs` consumes, from a data directory plus a plain-language description of what is in it. Scans the tree for Xenium runs, post-Xenium OME-TIFFs, alignment matrices and AnnData, has the user confirm every pairing, then writes and dry-run-validates the config. Use when the user wants to convert spatial data, asks for a config/jobs JSON, points at a data directory and describes it ("here's my kidney run with an H&E"), or asks how to set up a conversion.
---

# Build a conversion config from a directory + a description

`convert_tissue.py --jobs config.json` is the only way to convert data, and every
input is named explicitly in that config. This skill turns "here is a folder, here
is what's in it" into that file.

**The tool infers nothing from filenames — and neither should you.** Auto-discovery
was removed from `convert_tissue.py` precisely because silently pairing files by
name pairs the wrong ones, or quietly pairs nothing, with no way for the user to see
which rule fired. What makes inference acceptable *here* is that the user reviews it
before it is written. So: propose, show your reasoning, get confirmation. Never
write a pairing the user has not seen.

## Workflow

### 1. Scan

```bash
python .claude/skills/spatial-config/scan_inputs.py <DIR>
```

Use a Python with `h5py` (the repo `.venv` lacks it; conda base works). Add `--json`
if you want to process the output programmatically.

The scan identifies things only by format facts — `experiment.xenium` as a filename,
a CSV whose *contents* are a 3×3 affine with last row `0,0,1`, an `.h5ad`'s own
`obs['sample']` categories. It pairs nothing.

### 2. Reconcile the scan with what the user told you

Read their description against the inventory and resolve these, asking when unsure:

- **Which runs are actually tissues.** A run flagged `[symlink shim]` is a
  classic-layout shim built by a previous conversion from another run in the same
  tree — the same tissue twice. Convert the original, not the shim. Ask if unclear.
- **`tissue_id` for each run.** If an AnnData is involved, `tissue_id` **must equal**
  that tissue's value in `obs['sample']` — that is how prep splits the combined
  object. The scan prints the sample list; use those strings verbatim. With no
  AnnData, prefer `region_name` from `experiment.xenium`, or whatever the user calls
  it. Do not invent one from the directory name without saying so.
- **Which image belongs to which tissue, and which matrix to which image.** State
  your proposal and why ("`..._updated_he_image.ome.tif` and the run
  `..._updated_xe_outs` share the prefix `Xenium_V1_Human_Kidney_FFPE_Protein_updated`").
  If there is one run and one image, say so plainly and confirm. If there are several
  of each, list the options and ask.
- **Whether an image is pre-aligned.** No matrix means the round is already on the
  morphology pixel grid and gets resampled through the identity. That is a real,
  supported case — but it is also what happens when a matrix simply wasn't found, and
  the two look identical in the config. Always ask which one it is.
- **`invert`.** Only for a brightfield round meant as an overlay under the
  fluorescence channels. **Never for true-colour H&E** — inverting all three bands
  gives a colour negative with green tissue. If they want to see H&E as H&E, leave it
  off.
- **Shared vs per-tissue values.** Anything the same for every tissue goes at the top
  level; only differences go on a tissue.

### 3. Write the config

```json
{
  "anndata": "combined_tissues.h5ad",
  "cell_labels": "labels.csv=cell_id",
  "cell_levels": ["label_L1", "label_L2", "label_L3"],
  "description": "LN aging cohort",
  "tissues": [
    {"tissue_id": "TIS10736-002-001",
     "xenium_dir": "staging/TIS10736-002-001",
     "rounds": [
       {"name": "T1", "tif": "ome_tif/T1.ome.tif",
        "matrices": ["alignment/T1_matrix.csv"]},
       {"name": "T2", "tif": "ome_tif/T2.ome.tif",
        "matrices": ["alignment/T2_upper.csv", "alignment/T2_lower.csv"]},
       {"name": "HE", "tif": "ome_tif/he_prealigned.ome.tif"}
     ]},
    {"tissue_id": "TIS02790-001",
     "xenium_dir": "staging/TIS02790-001",
     "description": "no post-Xenium imaging",
     "anndata": "just_this_one.h5ad"}
  ]
}
```

Rules the loader enforces — get these right or it exits:

| | |
| --- | --- |
| Required per tissue | `tissue_id`, `xenium_dir` |
| Top level, allowed | `tissues`, `anndata`, `cell_labels`, `cell_levels`, `description` — **anything else is rejected**, so no comments or extra keys |
| Inheritance | the four shared keys at top level are defaults; the same key on a tissue overrides it |
| `tissue_id` | must be unique; duplicates are rejected |
| Bare list | a JSON array of tissues works when there are no shared defaults |

Per round: `name` (channel-name prefix), `tif`, optional `matrices` (list; omit for
pre-aligned; several means the tissue was aligned in pieces and gets composited by
per-pixel maximum), optional `invert`. A single `matrix` key is also accepted.

Use absolute paths, or paths relative to where the user will run the command — say
which you chose.

### 4. Validate

```bash
python batch_pipeline/convert_tissue.py --jobs <config> -o <OUT> --dry-run
```

This parses the config, applies inheritance, and prints one line per tissue with its
rounds — converting nothing. It catches missing keys, unknown top-level keys and
duplicate IDs. Show the user the output and confirm the tissue count and rounds match
what they described before they run it for real.

## Notes worth passing on

- **A run with no `transcripts.parquet`** converts fine; the app hides the transcripts
  layer and still shows cells and the image. The scan flags this. Mention it rather
  than letting them think it failed.
- **An all-`.zarr.zip` bundle** (XOA 4.0+) needs no special handling — a classic-layout
  shim is built automatically under `<output>_shims/`.
- **Conversion needs `scanpy` + `pyarrow`**, so run it under conda base, not the repo
  `.venv`.
- Runs are resumable via `<output>_state.json`; finished tissues are skipped unless
  `--force`. `--tissues ID...` converts a subset.
- The app shows at most 6 channels at once, so a 3-band H&E leaves room for three
  markers.
