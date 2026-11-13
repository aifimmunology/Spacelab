# Customizations
Many aspects of the app can be customized on a per-tissue basis. The `tissue-set-manifest.json` file serves 
a dual purpose of letting the app know what data are present and how they should be customized. All colors
can be customized per-tissue, as can metadata, mIF contrast limits, etc. 

`tissue-set-manifest.json` is keyed by the file name (excluding `.zarr`), one entry per tissue. After
it is generated you can hand-edit any entry to customize how the tissue appears.
All of the fields below are optional, and anything missing or malformed falls back
to the default behavior. 


## Deployment options

One key at the root of the manifest is an option for the whole deployment, not a tissue:

`allowCloudConnect`
: Whether users can connect the app to their own cloud storage. It defaults to `true`. Set it to
  `false` to hide the **Connect a data source** (database) icon from the header and the "Connect a
  Data Source" section from the help drawer, so the app only shows the tissues in this manifest.
  Only the manifest served by the deployment itself is read for this option; the manifest of a
  connected cloud folder cannot change it. Anything other than `false` leaves the icon on.

  ```json
  {
    "allowCloudConnect": false,
    "my-tissue-uuid": { "majorLabel": "TIS-001" }
  }
  ```

  Because it sits beside the tissue entries, tools that read the manifest skip this key rather than
  treating it as a tissue.

## Fields

`majorLabel`
: The card heading (the large text on the card). Set it to anything — sample
  name, condition, donor — not just a tissue ID.

`description`
: Longer free-form text shown on the tissue card.

`filterableMetadata`
: Key/value pairs used in the gallery page filters and search.

See this image for examples of how `majorLabel`, `description`, and `filterableMetadata` are
rendered in the app: 

```{image} images/tissue-manifest-example-card.png
:alt: tissue-manifest-example-card
:width: 400px
```

`sampleInfo`
: An ordered list of `{ "label", "value" }` rows shown in the `Data info` tab
  in the app once a tissue is loaded. Omit it, or leave it empty, to show
  nothing; rows missing a `label` are skipped.

`sampleInfo` is rendered in the app like this:

```{image} images/tissue-manifest-example-sidebar.png
:alt: tissue-manifest-example-sidebar
:width: 400px
```


`channels`
: Per-channel display settings, matched to the image's channels by exact `label`. Each entry
  takes `color` (hex, such as `"FFFFFF"`), `active` and `window`. The app reads `window.start`
  and `window.end` as the default slider position and `window.min` and `window.max` as the hard
  slider bounds; these override the contrast values baked into the OME-Zarr at prep time. A
  channel with `"active": false` is not displayed when the tissue opens, but can still be added
  from the **Add channel** dropdown. A `color` you set is kept when the channel is added; channels
  without one are given the next unused palette color. If two entries share a label, only the
  first is used.

`channelGroups`
: Named sets of image channels that the **Add channel** dropdown offers as one entry, such as a
  brightfield set. Choosing the entry adds all of its channels at once. Omit the field for no
  extra groups. See [Channel groups](#channel-groups).

  ```json
  "channelGroups": {
    "Brightfield": ["T1_BFMono", "T2_BFMono", "T3_BFMono"]
  }
  ```

`obsColumnsToKeep`
: Restricts the annotation dropdown to the listed obs columns. Omit the field
  entirely to show every available column.

`cellTypeHierarchy`
: A multi-level cell annotation (e.g. `label_L1` > `label_L2` > `label_L3`): which obs
  columns are its levels, and which cell types sit under each top-level group. The
  Cells layer legend then groups the cell types of a finer level under their parent.
  Omit the field for no grouping. See [Cell type hierarchy](#cell-type-hierarchy).

`geneGroups`
: Named lists of genes. Each group appears in the Transcripts menu in the order listed here,
  with a checkbox that turns all of its genes on or off at once (a dash means only some are on;
  expand a group to toggle its genes one by one). Selected genes are listed under their group. A group is either a plain
  list of genes, or an object with the list under `genes` and an optional boolean `active`;
  the tissue opens with the genes of every `"active": true` group already on. Other groups
  start off. Gene names are matched to the panel without regard to case; names the panel
  does not have are skipped and counted in the expanded group. Non-string entries and empty
  groups are ignored. A shared link restores its own gene selection instead of the active
  groups. Omit the field for no groups. See [The Transcripts layer](using-the-app.md).

  ```json
  "geneGroups": {
    "T cell": ["CD3E", "CD4", "CD8A"],
    "Myeloid": { "genes": ["CD14", "CD68"], "active": true }
  }
  ```

  The groups are shown in the Transcripts menu like this (the T cell group expanded):

  ```{image} images/transcripts-gene-groups-example.png
  :alt: The Transcripts layer with the T cell gene group expanded
  :width: 400px
  ```

`segmentations`
: Additional cell outlines, as a list of `{ "label", "path" }` entries. They are
  offered in a **Segmentation** dropdown at the top of the Cells layer menu, above
  the cell annotations, in the order listed here. The **first entry is what the tissue
  opens with**; the tissue's own outlines come last, as "Xenium segmentations", and are
  what the tissue opens with when the list is empty. The dropdown only appears when the
  list is non-empty. Entries without a string `label` or a non-empty `path` are skipped. See
  [Alternative segmentations](#alternative-segmentations) for where the files go
  and how they must be structured.

`customColors`
: Per obs column, `{ "continuous": <bool>, "colors": <dict | list> }`:

  - `continuous: false` → categorical; `colors` is `{ category: [R,G,B] }`.
    Any category you omit keeps its default palette color, and `colors` may be
    omitted entirely.
  - `continuous: true` → gradient; `colors` is a list of at least two `[R,G,B]`
    stops. Fewer than two valid stops falls back to viridis.

  The `continuous` flag also overrides the app's automatic type detection — set
  `continuous: false` to color a numeric column (like an integer ID) as discrete
  categories. Custom gradients apply to continuous cell annotations only; the
  gene-expression ("view as counts") overlay stays viridis.
  Colors are `[R, G, B]` integers in `0–255`; malformed values are ignored
  individually and fall back to the default.

`nCells`: Autogenerated. Probably won't need to edit.


Example manifest file using all of the above fields:
```javascript
{
  "<SpatialDataFileName>": {
    "majorLabel": "Sample A",
    "description": "This is my favorite tissue...",
    "nCells": "120k", 
    "filterableMetadata": { 
            "species": "Human", 
            "platform": "Xenium", 
            "tissueType": "PBMC",
            "disease": "Healthy"
        },
    "sampleInfo": [
      { "label": "Tissue source", "value": "Human tonsil" },
      { "label": "Prep",          "value": "FFPE" },
      { "label": "Cohort",        "value": "Cohort B" },
      { "label": "Disease",       "value": "N/A" }
    ],
    "channels": [
      { "label": "DAPI",  "color": "0000FF", "active": true,  "window": { 
                "min": 0, "max": 13200, "start": 100, "end": 4000 } 
            },
      { "label": "CD45",  "color": "00FF00", "active": true,  "window": { 
                "min": 0, "max": 9900,  "start": 50,  "end": 3000 } 
            },
      { "label": "panCK", "color": "FF0000", "active": false, "window": { 
                "min": 0, "max": 8000,  "start": 80,  "end": 2500 } 
            },
      { "label": "CD20",  "color": "FFFF00", "active": false, "window": { 
                "min": 0, "max": 7500,  "start": 60,  "end": 2200 } 
            }
    ],

    "obsColumnsToKeep": ["celltype_level_1", "celltype_level_2", "cluster_id", "conf_score"],
    "cellTypeHierarchy": {
      "levels": ["celltype_level_1", "celltype_level_2"],
      "children": {
        "Lymphoid": { "celltype_level_2": ["T cell", "B cell"] },
        "Myeloid":  { "celltype_level_2": ["Macrophage", "DC"] }
      }
    },
    "customColors": {
      "cellType": {
        "continuous": false,
        "colors": {
          "T cell": [150, 150, 150],
          "B cell": [200, 50, 50]
        }
      },
      "cluster_id": { "continuous": false },
      "conf_score": {
        "continuous": true,
        "colors": [[13, 8, 135], [156, 23, 158], [237, 121, 83], [240, 249, 33]]
      }
    }
  }
}
```



## Channel groups

Some imaging only makes sense with several channels shown together: the rounds of a
brightfield acquisition, or the red, green and blue bands of an H&E image. `channelGroups`
lets the manifest say which channels belong together, so the **Add channel** dropdown shows
them as a single entry instead of one entry per channel.

Each key is the name shown in the dropdown, and each value is a list of channel labels:

```json
"channels": [
  { "label": "DAPI (Nuclear)", "color": "0000FF", "active": false },
  { "label": "T1_BFMono", "color": "FFFFFF", "active": true,
    "window": { "min": 0, "max": 60000, "start": 25000, "end": 31000 } },
  { "label": "T2_BFMono", "color": "FFFFFF", "active": true,
    "window": { "min": 0, "max": 60000, "start": 25000, "end": 31000 } }
],
"channelGroups": {
  "Brightfield": ["T1_BFMono", "T2_BFMono"]
}
```

In the dropdown, the group is listed as **Brightfield**, with "2 channels" beside it. Choosing it
adds both channels, and each then appears in the marker list with its own visibility, color and
contrast controls.

How groups are resolved:

- Labels are matched exactly against the image's channel labels. A label the image doesn't
  have is skipped.
- A channel belongs to at most one group: the first one, in the order listed, that names it.
- A group left with fewer than two channels is ignored, and its channels stay individually
  selectable.
- Grouped channels are no longer offered one by one. Channels that are in no group appear as
  usual.
- The dropdown shows a group until all of its channels are displayed.
- The viewer displays at most six markers. A group is disabled, with a "remove N markers" hint,
  while there is not enough room for all of its channels.
- Channels named `<name>_R`, `<name>_G` and `<name>_B` (as written for H&E images) are grouped
  automatically as `<name>`. You only need `channelGroups` for these if you want a different
  name or order, or for sets that don't follow that pattern.

Groups only control how channels are added. To have a group already on screen when the tissue
opens, give its channels `"active": true` in `channels`; its other channels can be set to
`"active": false`. To keep the channels of a group visually consistent, give each a `color` and
the same `window` in `channels`.

## Cell type hierarchy

Cell types are often annotated at several resolutions, each in its own obs column: a
coarse `label_L1` (Lymphoid, Myeloid, Stromal, ...), a finer `label_L2` (B cell, CD4 T
cell, FRC, ...), and so on. `cellTypeHierarchy` tells the app how those columns nest.
The manifest is the only place the app gets it from: it is written by hand, and never
built from, or checked against, the data. It exists purely to group cells in the legend,
so it can be as tidy or as rough as you like.

```javascript
"cellTypeHierarchy": {
  "levels": ["label_L1", "label_L2", "label_L3"],
  "children": {
    "Stromal": {
      "label_L2": ["Adipocyte", "FDC", "FRC", "VSMC"],
      "label_L3": ["ACTA2 FRC", "Adipocyte", "FDC", "FRC", "VSMC"]
    },
    "Myeloid": {
      "label_L2": ["Myeloid"],
      "label_L3": ["Activated DC", "DC", "Macrophage"]
    }
  }
}
```

`levels`
: The obs columns, coarsest first. At least two. The first is the top level.

`children`
: One entry for each value of the top-level column (`Stromal`, `Myeloid`, ...). Under
  it, for each of the finer `levels` you want grouped, list the cell types that fall
  under that parent in that column. Spelling and case must match the obs values
  exactly.

In the app:

- The `levels` columns are listed first in the Cells layer annotation dropdown, in the
  order given, ahead of the other columns.
- Plotting a finer level (`label_L2`, `label_L3`) groups its legend, and the legend on a
  downloaded image, under the top-level parent. The groups appear in the order the
  parents are listed in `children`, and cell types within a group are sorted by cell
  count. Plotting the top level itself, or any column not in `levels`, is not grouped.
- A cell type not listed under any parent is shown as a group of its own, after the
  listed groups, so a missing entry is visible rather than lost.

Notes:

- The app does not validate the hierarchy against the data. Names that match no value in
  the obs column are simply never used, and the same cell type may be listed under
  several parents. The legend finds a cell type's group by name, so a name listed more
  than once is placed under the first parent (in `children` order) that lists it.
- Each tissue has its own entry, so list the cell types that tissue has, or copy the
  same block into every entry.
- The field is ignored, with no grouping, if `levels` has fewer than two columns or
  `children` is empty. Malformed pieces inside it (non-string names, children listed
  for a column that is not a level) are skipped individually.
- A hierarchy stored in the data files is not read. The allen format's old
  `celltype_hierarchy` zarr attribute, and `--cell-levels` in the prep scripts (now
  ignored), no longer do anything: copy the groupings you want into `cellTypeHierarchy`.

## Alternative segmentations

Each `segmentations` entry's `path` names a flat polygon zarr group inside the
tissue's `cells/uns/` directory. The group holds a `polygon_vertices` float32
array with the same number of vertices for every cell, and a `.zattrs` with
`polygon_offset` (2 × vertices per cell). Cell *i* of the group must be row *i*
of the tissue's obs table. Because the first entry is shown by default, its cell
count should match the obs table: with a different count the cells cannot be
coloured by annotation, and a lasso cannot name their barcodes.

To make one from a GeoJSON file (for example Baysor output), run
`scripts/geojson_to_flat_zarr.py` on it and use the output directory name as
the `path`.
