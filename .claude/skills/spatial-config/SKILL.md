---
name: spatial-config
description: Build the conversion config JSON that `batch_pipeline/convert_tissue.py --jobs` consumes, from a directory listing plus a plain-language description of what is in it. Works from an `ls -R` listing the user pastes (it never reads the user's data unless they grant access), asks follow-up questions for anything the listing cannot show, has the user confirm every pairing, then writes and dry-run-validates the config. Use when the user wants to convert spatial data, asks for a config/jobs JSON, pastes a directory listing or describes their data ("here's my kidney run with an H&E"), or asks how to set up a conversion.
---

# Build a conversion config from an `ls -R` listing + a description

`convert_tissue.py --jobs config.json` is the only way to convert data, and every
input is named explicitly in that config. This skill turns "here is my `ls -R`, here
is what's in it" into that file.

**The tool infers nothing from filenames — and neither should you.** Auto-discovery
was removed from `convert_tissue.py` precisely because silently pairing files by
name pairs the wrong ones, or quietly pairs nothing, with no way for the user to see
which rule fired. What makes inference acceptable *here* is that the user reviews it
before it is written. So: propose, show your reasoning, get confirmation. Never
write a pairing the user has not seen.

## Workflow

**Never read the user's data unless they explicitly grant access.** No `ls`, `find`,
`cat`, `h5py`, or scripts against their data paths on your own initiative — the user
supplies the file structure, and everything the listing cannot tell you, you ask for.
If they say you may look at a specific file or directory, read only that. Ask as many follow-up questions
as it takes — a config built on a guess converts silently and wrong.

### 1. Get the listing

Ask the user to run, from the directory that holds their data, and paste the output:

```bash
cd <DATA_DIR> && pwd && ls -R
```

`pwd` gives the absolute root that every relative path in the listing hangs off —
you need it to write paths. If they paste `ls -R` without it, ask where it was run.
If the listing is huge (a Xenium run's `morphology_focus/`, `.zarr` stores and
analysis folders produce thousands of lines), `ls -R | grep -v '\.zarr/'` or pasting
only the relevant subtrees is fine — but then ask whether anything was left out.

### 2. Build an inventory from the listing

Read `ls -R` as blocks: each `path:` header followed by that directory's entries.
Identify only by format facts, and write down which fact you used:

| Thing | Evidence in the listing |
| --- | --- |
| Xenium run (one tissue) | a directory containing `experiment.xenium` |
| Classic layout | that run also lists `transcripts.parquet` and `cell_feature_matrix.h5` |
| Zarr-zip layout (XOA 4.0+) | `cells.zarr.zip`, `cell_feature_matrix.zarr.zip`, `transcripts.zarr.zip` |
| No transcripts | a run without `transcripts.parquet` (converts fine, no transcripts layer) |
| Post-Xenium image candidate | `*.ome.tif` / `*.ome.tiff` **outside** any run directory |
| Alignment matrix candidate | a `.csv` outside any run — the listing cannot prove it is a matrix |
| AnnData | `*.h5ad` |

Show the user this inventory before going further, as a short list per category.

### 3. Ask for what `ls -R` cannot show

The listing has names only — no contents, no symlinks, no sizes. Ask for each of
these that applies (batch the questions; use AskUserQuestion when the choices are
enumerable):

- **Which CSVs are alignment matrices.** A real one is a 3×3 affine whose last row
  is `0,0,1`. Ask them to confirm, or to paste `cat <file.csv>` for any that are
  ambiguous. Never treat a CSV as a matrix because of its name.
- **`tissue_id` for each run.** With an AnnData, `tissue_id` **must equal** that
  tissue's value in `obs['sample']` — that is how prep splits the combined object.
  Ask them for the exact strings, e.g. by running:
  ```bash
  python -c "import h5py,sys; f=h5py.File(sys.argv[1]); print([c.decode() for c in f['obs/sample/categories'][:]])" <file.h5ad>
  ```
  Use the result verbatim. With no AnnData, ask what they call each tissue; the
  `region_name` in `experiment.xenium` is a good default if they paste it. Do not
  invent an ID from the directory name without saying so.
- **Which runs are actually tissues.** A run left behind by a previous conversion
  (under `<output>_shims/`, or a `morphology_focus` that is a symlink) is the same
  tissue twice. `ls -R` cannot show symlinks — if two runs look like duplicates, ask.
- **Which image belongs to which tissue, and which matrix to which image.** State
  your proposal and why ("`..._updated_he_image.ome.tif` and the run
  `..._updated_xe_outs` share the prefix `Xenium_V1_Human_Kidney_FFPE_Protein_updated`").
  One run and one image: say so plainly and confirm. Several: list the options and ask.
- **Whether an image is pre-aligned.** No matrix means the round is already on the
  morphology pixel grid and gets resampled through the identity. That is a real,
  supported case — but it is also what happens when a matrix is simply missing from
  the listing, and the two look identical in the config. Always ask which one it is.
- **A round name** for each image (the channel-name prefix in the app, e.g. `HE`, `T1`).
- **`invert`.** Only for a brightfield round meant as an overlay under the
  fluorescence channels. **Never for true-colour H&E** — inverting all three bands
  gives a colour negative with green tissue. If they want to see H&E as H&E, leave it
  off.
- **Cell labels / levels.** If a labels CSV is involved, ask for its cell-ID column
  (`cell_labels: "labels.csv=cell_id"`) and which columns are the annotation levels.
- **Shared vs per-tissue values.** Anything the same for every tissue goes at the top
  level; only differences go on a tissue.

Keep asking until every pairing and every value in the config is one the user has
confirmed. Never write a pairing the user has not seen.

### 4. Write the config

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

### 5. Validate

```bash
python batch_pipeline/convert_tissue.py --jobs <config> -o <OUT> --dry-run
```

This parses the config, applies inheritance, and prints one line per tissue with its
rounds — converting nothing. It catches missing keys, unknown top-level keys and
duplicate IDs. Show the user the output and confirm the tissue count and rounds match
what they described before they run it for real.

## Notes worth passing on

- **A run with no `transcripts.parquet`** converts fine; the app hides the transcripts
  layer and still shows cells and the image. A run listing no `transcripts.parquet` shows this. Mention it rather
  than letting them think it failed.
- **An all-`.zarr.zip` bundle** (XOA 4.0+) needs no special handling — a classic-layout
  shim is built automatically under `<output>_shims/`.
- **Conversion needs `scanpy` + `pyarrow`**, so run it under conda base, not the repo
  `.venv`.
- Runs are resumable via `<output>_state.json`; finished tissues are skipped unless
  `--force`. `--tissues ID...` converts a subset.
- The app shows at most 6 channels at once, so a 3-band H&E leaves room for three
  markers.
