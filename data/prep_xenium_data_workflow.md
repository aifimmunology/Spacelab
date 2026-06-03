# `prep_xenium_data.py` workflow

High-level control flow of the data prep script. It runs in one of three modes
(`--test`, `--manifest`, or the full conversion pipeline), where the full
pipeline takes input either from HISE UUIDs (`-u`) or local directories (`-d`).

> Rendered image below; the Mermaid source follows (renders on GitHub or with a
> Mermaid-capable Markdown preview). Regenerate the PNG with:
> `npx @mermaid-js/mermaid-cli -i prep_xenium_data_workflow.mmd -o prep_xenium_data_workflow.png -b white -s 2`

![prep_xenium_data.py workflow](./prep_xenium_data_workflow.png)

```mermaid
flowchart TD
    Start(["python prep_xenium_data.py"]) --> Parse["Parse CLI args"]
    Parse --> Test{"--test ?"}
    Test -->|yes| SelfTests["run_self_tests()"]
    SelfTests --> End1(["exit"])
    Test -->|no| Manifest{"--manifest DIR ?"}
    Manifest -->|yes| GenManifest["generate_manifest_only()<br/>scan *-spatial-viz.zarr folders<br/>read gene_panel.json + cell count<br/>resolve tissueID via HISE (file.batchID)<br/>write tissue-set-manifest.json"]
    GenManifest --> End2(["exit"])
    Manifest -->|no| Mode{"Input mode"}

    %% --- input modes ---
    Mode -->|"-u / --uuids (HISE)"| Hise["get_file_descriptors()<br/>build filterable metadata dict"]
    Hise --> Cached{"Files already cached?"}
    Cached -->|no| Cache["cache_files() + untar runs<br/>fetch cellcharter / gene panel / celltypist"]
    Cached -->|yes| SkipCache["reuse cached files<br/>build tissue→uuid map"]

    Mode -->|"-d / --dirs (local)"| Local["validate dirs + required files<br/>(-t, -c, -g, -l)<br/>generate uuids"]

    Mode -->|neither| ErrMode["log error"]
    ErrMode --> End3(["exit"])

    %% --- prep config ---
    Cache --> Labels
    Local --> Labels
    Labels["merge cellcharter h5ad + label CSVs<br/>write custom_labels.csv per uuid"] --> Config
    SkipCache --> Config

    Config["build base_config tissues<br/>write data-convert-config.json"] --> Bf{"bioformats2raw needed?"}
    Bf -->|yes| CheckBf["verify bioformats2raw installed"]
    CheckBf --> Loop
    Bf -->|no| Loop

    %% --- per-tissue loop ---
    Loop["for each tissue"] --> FindFiles["locate cells.zarr.zip, transcripts.parquet / .zarr.zip,<br/>ome-tiff, gene_panel.json, dataset_config.json"]
    FindFiles --> HasImg{"ome-tiff present and<br/>not --skip-tiff-processing?"}

    HasImg -->|"yes — XOA &lt; v4"| Xoa3["process_image_and_metadata_xoa_3()<br/>validate + exclude corrupt JPEG-2000 tiles<br/>build thumbnail, merge channels<br/>bioformats2raw, inject .zattrs"]
    HasImg -->|"yes — XOA v4+"| Xoa4["process_image_and_metadata_xoa_4_plus()<br/>omeconvert.py, bioformats2raw"]
    Xoa4 --> Finalize["finalize_zarr_metadata_and_thumbnail()<br/>data-driven contrast limits + thumbnail"]
    HasImg -->|no| MkDir["create empty master zarr dir"]

    Xoa3 --> Cells
    Finalize --> Cells
    MkDir --> Cells

    Cells["generate_cell_info_zarr()<br/>cell polygons, annotations, celltype hierarchy"] --> Transcripts["reformat_and_update_transcripts()<br/>parquet → per-gene zarr + density"]
    Transcripts --> CopyMeta["copy gene_panel.json + dataset_config.json<br/>parse species / tissueType"]
    CopyMeta --> Entry["add tissue entry + filterableMetadata<br/>(+ HISE -m columns, lists → multiple values)"]
    Entry --> More{"more tissues?"}
    More -->|yes| Loop
    More -->|no| WriteManifest["write tissue-set-manifest.json"]
    WriteManifest --> Done(["pipeline complete"])
```

## Output

All artifacts are written to `/home/workspace/spatial-viz-tmp_app_ready`:

- `{uuid}-spatial-viz.zarr/` — per-tissue OME-Zarr image pyramid plus `cells/`,
  `transcripts/`, `gene_panel.json`, `dataset_config.json`, and `thumbnail.png`.
- `data-convert-config.json` — the resolved per-tissue conversion config.
- `tissue-set-manifest.json` — the manifest the app reads to populate the
  multi-tissue landing page (tissueID, description, cell count, filterable metadata).