# Customizations

Much of how the app shows each tissue can be customized. The `tissue-set-manifest.json` file
does two jobs: it tells the app which data are available, and it holds each tissue's
customizations. You can set colors, metadata, image contrast limits and more for each tissue.

`tissue-set-manifest.json` has one entry per tissue, keyed by the file name (without `.zarr`).
After the file is generated, you can edit any entry by hand to change how that tissue appears.
Every field below is optional. If a field is missing or invalid, the app uses its default
behavior.


## Deployment options

One key at the top level of the manifest applies to the whole deployment instead of a single
tissue:

`allowCloudConnect`
: Whether users can connect the app to their own cloud storage. The default is `true`. Set it to
  `false` to hide the **Connect a data source** (database) icon in the header and the "Connect a
  Data Source" section in the help menu, so the app only shows the tissues in this manifest.
  The app only reads this option from the deployment's own manifest. The manifest in a connected
  cloud folder can't change it. Any value other than `false` keeps the icon.

  ```json
  {
    "allowCloudConnect": false,
    "my-tissue-uuid": { "majorLabel": "TIS-001" }
  }
  ```

  Because this key sits next to the tissue entries, tools that read the manifest skip it instead
  of treating it as a tissue.

## Fields

`majorLabel`
: The heading on the tissue card. It can be anything, such as a sample name, condition or donor,
  not just a tissue ID.

`description`
: Longer free text shown on the tissue card.

`filterableMetadata`
: Key/value pairs used for the gallery page filters and search.

This image shows how `majorLabel`, `description` and `filterableMetadata` appear in the app:

```{image} images/tissue-manifest-example-card.png
:alt: A tissue card showing its majorLabel, description and filterableMetadata
:width: 400px
```

`sampleInfo`
: An ordered list of `{ "label", "value" }` rows shown in the **Data info** tab once a tissue is
  open. Leave it out, or leave it empty, to show nothing. Rows without a `label` are skipped.

`sampleInfo` appears in the app like this:

```{image} images/tissue-manifest-example-sidebar.png
:alt: The Data info tab showing sampleInfo rows
:width: 400px
```


`channels`
: Display settings for each image channel, matched to the image's channels by exact `label`.
  Each entry takes `color` (hex, such as `"FFFFFF"`), `active` and `window`. The app uses
  `window.start` and `window.end` as the slider's starting position, and `window.min` and
  `window.max` as the slider's limits. These replace the contrast values stored in the OME-Zarr
  when it was prepared. A channel with `"active": false` isn't shown when the tissue opens, but
  you can still add it from the **Add channel** dropdown. A channel keeps the `color` you set
  when it is added. Channels without one get the next unused palette color. If two entries have
  the same label, only the first is used.

`channelGroups`
: Named sets of image channels that the **Add channel** dropdown offers as one entry, such as a
  brightfield set. Choosing the entry adds all of its channels at once. Leave the field out for
  no groups. See [Channel groups](#channel-groups).

  ```json
  "channelGroups": {
    "Brightfield": ["T1_BFMono", "T2_BFMono", "T3_BFMono"]
  }
  ```

`obsColumnsToKeep`
: Limits the annotation dropdown to the listed obs columns. Leave the field out to show every
  column.

`cellTypeHierarchy`
: A cell annotation with several levels (for example `label_L1` > `label_L2` > `label_L3`): which
  obs columns are its levels, and which cell types belong under each top-level group. The Cells
  layer legend then groups the cell types of a finer level under their parent. Leave the field
  out for no grouping. See [Cell type hierarchy](#cell-type-hierarchy).

`geneGroups`
: Named lists of genes. Each group appears in the Transcripts menu in the order listed, with a
  checkbox that turns all of its genes on or off. A dash in the checkbox means only some are on.
  Expand a group to turn its genes on or off one at a time. Selected genes are listed under their
  group.

  A group is either a plain list of genes, or an object with the list under `genes` and an
  optional `active` true/false value. When the tissue opens, the genes of every `"active": true`
  group are already on, and the other groups start off. Gene names are matched to the panel
  without regard to case. Names the panel doesn't have are skipped and counted in the expanded
  group. Entries that aren't text, and empty groups, are ignored. A shared link uses its own gene
  selection instead of the active groups. Leave the field out for no groups. See [The
  Transcripts layer](using-the-app.md).

  ```json
  "geneGroups": {
    "T cell": ["CD3E", "CD4", "CD8A"],
    "Myeloid": { "genes": ["CD14", "CD68"], "active": true }
  }
  ```

  The groups appear in the Transcripts menu like this (with the T cell group expanded):

  ```{image} images/transcripts-gene-groups-example.png
  :alt: The Transcripts layer with the T cell gene group expanded
  :width: 400px
  ```

`segmentations`
: Extra sets of cell outlines, as a list of `{ "label", "path" }` entries. They appear in a
  **Segmentation** dropdown at the top of the Cells layer menu, above the cell annotations, in the
  order listed. **The tissue opens with the first entry.** The tissue's own outlines are listed
  last, as "Xenium segmentations", and the tissue opens with them if the list is empty. The
  dropdown only appears when the list has entries. Entries without a text `label` or a `path` are
  skipped. See [Alternative segmentations](#alternative-segmentations) for where the files go
  and how they must be structured.

`customColors`
: For each obs column, `{ "continuous": <bool>, "colors": <dict | list> }`:

  - `continuous: false` means categorical. `colors` is `{ category: [R,G,B] }`. Any category you
    leave out keeps its default color, and you can leave out `colors` entirely.
  - `continuous: true` means a color scale. `colors` is a list of at least two `[R,G,B]` colors.
    With fewer than two valid colors, the app uses viridis.

  The `continuous` flag also overrides the app's own guess at the column type. Set
  `continuous: false` to color a numeric column, such as an integer ID, as separate categories.
  Custom color scales only apply to continuous cell annotations. The gene expression coloring
  ("view as counts") always uses viridis. Colors are `[R, G, B]` whole numbers from `0` to `255`.
  Invalid values are ignored one by one and replaced with the default.

`nCells`
: Filled in automatically. You usually don't need to edit it.


An example manifest that uses all of the fields above:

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

Some images only make sense with several channels shown together, such as the rounds of a
brightfield image or the red, green and blue channels of an H&E image. `channelGroups` tells the
app which channels belong together, so the **Add channel** dropdown shows them as one entry
instead of one entry per channel.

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

In the dropdown, this group is listed as **Brightfield**, with "2 channels" next to it. Choosing
it adds both channels. Each one then appears in the channel list with its own visibility, color
and contrast controls.

How groups work:

- Labels must exactly match the image's channel labels. A label the image doesn't have is
  skipped.
- A channel can only be in one group: the first group, in the order listed, that names it.
- A group with fewer than two channels left is ignored, and its channels can be added one by one.
- Channels in a group are no longer offered on their own. Channels that aren't in any group are
  listed as usual.
- A group stays in the dropdown until all of its channels are shown.
- The viewer shows at most six channels. A group is disabled, with a "remove N markers" hint,
  when there isn't room for all of its channels.
- Channels named `<name>_R`, `<name>_G` and `<name>_B` (as written for H&E images) are grouped
  automatically as `<name>`. You only need `channelGroups` for these if you want a different name
  or order, or for sets that use other names.

Groups only control how channels are added. To show a group when the tissue opens, set its
channels to `"active": true` in `channels`, and set other channels to `"active": false` if you
like. To keep a group's channels looking consistent, give each one a `color` and the same
`window` in `channels`.

## Cell type hierarchy

Cell types are often annotated at several levels of detail, each in its own obs column. For
example, `label_L1` might hold broad types (Lymphoid, Myeloid, Stromal, ...) and `label_L2` finer
ones (B cell, CD4 T cell, FRC, ...). `cellTypeHierarchy` tells the app how these columns fit
together. The app only gets this from the manifest. You write it by hand, and the app never
builds it from or checks it against the data. It is only used to group cell types in the legend,
so it doesn't need to be complete.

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
: The obs columns, from broadest to finest. You need at least two. The first is the top level.

`children`
: One entry for each value of the top-level column (`Stromal`, `Myeloid`, ...). Inside each entry,
  for each finer level you want grouped, list the cell types in that column that belong under
  this parent. Names must match the obs values exactly, including case.

In the app:

- The `levels` columns are listed first in the Cells layer annotation dropdown, in the order
  given, before the other columns.
- Showing a finer level (`label_L2`, `label_L3`) groups its legend under the top-level parents,
  including in downloaded images. Groups appear in the order the parents are listed in
  `children`, and cell types within a group are sorted by cell count. Showing the top level, or
  any column not in `levels`, isn't grouped.
- A cell type that isn't listed under any parent gets its own group, after the listed groups, so
  you can see it is missing.

Notes:

- The app doesn't check the hierarchy against the data. Names that don't match any value in the
  obs column are never used, and a cell type can be listed under several parents. The legend
  finds a cell type's group by name, so a cell type listed more than once goes under the first
  parent (in `children` order) that lists it.
- Each tissue has its own entry, so list the cell types that tissue has, or copy the same block
  into every entry.
- The field is ignored, with no grouping, if `levels` has fewer than two columns or `children` is
  empty. Invalid parts, such as names that aren't text or children listed for a column that isn't
  a level, are skipped one by one.
- A hierarchy stored in the data files isn't used. The allen format's old `celltype_hierarchy`
  zarr attribute and the `--cell-levels` option in the prep scripts no longer do anything. Copy
  the groupings you want into `cellTypeHierarchy`.

## Alternative segmentations

Each `segmentations` entry's `path` names a flat polygon zarr group inside the tissue's
`cells/uns/` folder. The group holds a `polygon_vertices` float32 array with the same number of
vertices for every cell, and a `.zattrs` file with `polygon_offset` (2 × vertices per cell).
Cell *i* in the group must be row *i* of the tissue's obs table. Because the first entry is
shown by default, its cell count should match the obs table. If the counts differ, the cells
can't be colored by annotation, and the lasso can't give their barcodes.

To make one from a GeoJSON file (for example Baysor output), run
`scripts/geojson_to_flat_zarr.py` on it and use the output folder name as the `path`.
