# Converting data

## Overview and supported data
Data must be converted into a format that is performant for cloud-backed browser web applications. 
Data conversion is accomplished with a config file that describes the input data (more below).

Supported input data: 
- 10x Xenium (all panels)
- 10x Atera 
- Leica Cell DIVE 

Flexible support:
Any multiplexed immunofluorescence imaging in a multiscaled OME-Zarr format should also work,
as long as it also gets a `tissue-set-manifest.json` to describe the data. You can validate your
OME-Zarr with the <a href="https://ome.github.io/ome-ngff-validator/" target="_blank">OME-NGFF Validator tool</a>. 

## Prerequisites
- <a href="https://docs.docker.com/get-started/get-docker/" target="_blank">Docker</a> (required) 
- <a href="https://code.claude.com/docs/en/quickstart" target="_blank">Claude Code</a> (optional)

## Convert the data

1. Speficy inputs with a conversion config ([example config](#example-config)). With Claude Code, the `/convert-data` skill
   provided in this repository reads your input directory and writes the config for you:

   ```text
   /convert-data read /path/to/input/data and generate run config for batch_pipeline/. Save config to /path/to/output
   ```


2. Build the Docker image and run it, mounting the directory that holds the
   config and the input data it references at `/data`:

   Build the image
   ```bash
   docker build -t convert-tissue -f batch_pipeline/Dockerfile .
   ```

   Convert the data. Only make changes to `<edit me ...>`
   ```bash
   docker run --rm \
     -v <edit me with your data path>:/data \
     convert-tissue \
     --jobs /data/convert_config.json -o /data/<edit me with output name>

   ```

3. Point the app at the converted output with the DATA_DIR env variable:

   ```bash
   DATA_DIR=/path/to/output_app_ready bun run dev
   ```

`DATA_DIR` must point to a `*_app_ready` directory. If it is omitted the app
still runs but shows no tissues.

### Example config

The simplest usage provides a tissue ID and path to Xenium outputs:

```json
[
  {"tissue_id": "Xenim-tissue-001", "xenium_dir": "/path/to/xenium/output/001"},
  {"tissue_id": "Xenium-tissue-002", "xenium_dir": "/path/to/xenium/output/002"}
]
```

A more complex example:

```
{
  ### project/cohort level info that applies to all tissues in this set ###
  ### For example, an assembled AnnData object of all tissues, or a CSV of barcodes + cell annotations ###
  "anndata": "combined_tissues.h5ad",
  "cell_labels": "labels/cohort_labels.csv=cell_id",

  ### cell_levels denotes hierarchical cell label ordering. Coarser labels to more ganular labels ###
  "cell_levels": ["label_L1", "label_L2", "label_L3"],
  "description": "LN aging cohort",

  ### One entry to tissues per Xenium run ###
  "tissues": [
    {
      "tissue_id": "TIS02790-001",
      "xenium_dir": "staging/TIS02790-001"
    },
    {
      "tissue_id": "TIS10736-002-001",
      "xenium_dir": "staging/TIS10736-002-001",
      "description": "overrides the shared description for this card only",

      ### rounds of post-Xenium imaging ###
      "rounds": [
        {
          "name": "T1",
          "tif": "ome_tif/TIS10736_T1.ome.tif",
          "matrices": ["alignment/TIS10736_T1_imagealignment.csv"]
        },
        {
          "name": "T2",
          "tif": "ome_tif/TIS10736_T2.ome.tif",
          "matrices": [
            "alignment/TIS10736_T2_upper.csv",
            "alignment/TIS10736_T2_lower.csv"
          ]
        },
        {
          "name": "BF",
          "tif": "ome_tif/TIS10736_brightfield.ome.tif",
          "matrix": "alignment/TIS10736_BF_imagealignment.csv",
          "invert": true
        },
        {
          "name": "HE",
          "tif": "ome_tif/TIS10736_he_prealigned.ome.tif"
        }
      ]
    },
    {
      "tissue_id": "Xenium_V1_Human_Kidney_FFPE_Protein",
      "xenium_dir": "kidney/Xenium_V1_Human_Kidney_FFPE_Protein_outs",
      "description": "not part of the cohort h5ad, so it opts out with null",
      "anndata": null,

      ### provide downstream labels to this tissue only ###
      ### format is "/path/to/labels.csv=CELL_BARCODE_COL_NAME" ###
      ### all other columns are assumed to be cell annotations to be added ###
      "cell_labels": "labels/kidney_only.csv=cell_id",
      "cell_levels": ["celltype_coarse", "celltype_fine"]
    }
  ]
}
```



## Config keys

`anndata`, `cell_labels`, `cell_levels` and `description` at the **top level** are
defaults every tissue inherits; the same key **on a tissue** overrides it, and
setting it to `null` on a tissue opts that tissue out. The only legal top-level
keys are those four plus `tissues` — anything else is **rejected**, so a typo in a
shared default fails loudly instead of quietly applying to nothing. A duplicate
`tissue_id` is rejected too.

| Key | Where | Required | Description |
| --- | --- | --- | --- |
| `tissues` | top level | **yes** | The list of tissues to convert. Must be non-empty. |
| `tissue_id` | tissue | **yes** | Card label, and the `sample` value matched in `anndata`. Must be unique across the config. |
| `xenium_dir` | tissue | **yes** | The Xenium run output directory. |
| `rounds` | tissue | no | Post-Xenium imaging rounds (see below). Omit for a tissue with no extra imaging. |
| `description` | both | no | Text shown on the tissue card. Omitted means no description. |
| `anndata` | both | no | A single `.h5ad` covering many tissues, split by its `sample` obs column (sample id == `tissue_id`). Without one, labels fall back to the run's own clusterings. |
| `cell_labels` | both | no | A celltypist/custom labels CSV as `PATH=BARCODE_COL` (e.g. `labels.csv=cell_id`). Name the ID column `cell_id`. |
| `cell_levels` | both | no | Cell hierarchy level names (e.g. `["aifi_l1", "aifi_l2"]`); must exist as columns in `cell_labels` or in the `anndata` obs. Without it the annotations are still selectable, just flat. |

### Rounds

`rounds` referrs to post-Xenium imaging rounds as an OME-Tiff file. Provide alignment 
matrices to have the pipeline handle alignment.

Each entry in `rounds`:

| Key | Required | Description |
| --- | --- | --- |
| `name` | **yes** | Channel-name prefix for the round's planes. |
| `tif` | **yes** | The round's OME-TIFF. |
| `matrices` | no | Xenium Explorer alignment matrices, as a list. **Omit when the image is already on the morphology grid** — it is then resampled through the identity. Several matrices means the tissue was aligned in pieces: the image is warped once per matrix and composited with a per-pixel maximum. |
| `matrix` | no | Singular alias for a `matrices` list of one. Use either, not both. |
| `invert` | no | `true` inverts the round so dark brightfield tissue reads bright and composites over the fluorescence channels. Defaults to `false`. For an RGB round this yields a colour **negative** (H&E nuclei turn green), so leave it off for true-colour H&E. |

:::{warning}
A missing `matrices` and a *genuinely* pre-aligned image look identical in the
config, so be deliberate about which you mean — an image that should have been
warped but lost its matrix converts silently, just misregistered.
:::

Rounds may be planar multi-channel or interleaved RGB(e.g. H&E). One output channel per plane, 
appended after the morphology channels.

Channel display metadata is handled for you: the first four morphology channels get
the app's default palette, an RGB round keeps its natural red/green/blue so enabling
all three reads as true colour, and contrast windows are recomputed from the data.
An RGB round's three bands are pinned to one shared window — per-band auto-contrast
would move the neutral white point and oversaturate the tissue.

:::{note}
The app shows at most 6 channels at once (`MAX_ACTIVE_CHANNELS`), so a
true-colour H&E round leaves room for three markers alongside it.
:::

## Command-line flags

The config carries the data; the command line carries only how to run.

| Flag | Description |
| --- | --- |
| `--jobs <config.json>` | **Required.** The config described above. |
| `-o`, `--output` | Output base; tissues land in `<output>_app_ready`. |
| `--tissues ID...` | Convert only these `tissue_id`s from the config. |
| `--dry-run` | List what the config resolved to, and convert nothing. |
| `--force` | Re-run tissues already marked done. |
| `--skip-image` | Cells/transcripts only; leave the image untouched. |
| `--level <n>` | Morphology pyramid level to build from (0 = full resolution). |
| `--levels <n>` | How many pyramid levels to write (0 = all). |
| `--order <n>` | Warp interpolation: 1 = bilinear (default), 3 = cubic. |
| `--workers <n>`, `--min-free-gb <n>` | Warp thread count / disk headroom check. |


## Regenerating only the tissue manifest

Rebuild `tissue-set-manifest.json` from an already-processed output directory —
no data conversion or other writes:

```bash
python ./data/prep_xenium_data.py --manifest /path/to/spatial-viz-tmp_app_ready
```
