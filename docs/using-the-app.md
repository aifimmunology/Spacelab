# Using the app

## Finding a tissue on the landing page

The landing page shows **15 tissue cards per page**. It only loads thumbnails for the page you
are on, so it stays fast even with hundreds of tissues. The search box floats at the top of the
page. The pager and the result count float at the bottom, for example
`|< < 1 2 3 4 > >| | 1–15 of 214 tissues`. When all results fit on one page, only the count is
shown (`3 of 100 tissues`).

The filters and your saved views are in side panels. Both start closed, and you open them with
the icons next to the search box. The filter icon shows a badge with the number of active
filters, so you can tell a filter is on even when its panel is closed. On phones, the panels
open as drawers over the cards.

Each card shows the first two lines of the tissue's description. If it is longer, click
**More** under it to read the full text in a pop-up. Click outside it or press `Esc` to close
it.

```{image} images/landing-page-usage.webp
:alt: The landing page with the Filters panel open on the left, tissue cards in the middle under the search box, and the Saved views panel open on the right
:width: 700px
```

### Search and filters

Search and filters apply to the **whole tissue set**, not just the page you are on. You can use
both at once: a tissue is shown only if it matches the filters and the search. Click the **✕**
in the search box, or press `Escape`, to clear the search.

Search ignores case. Every word you type must match somewhere, in any order, so `node lymph`
finds a lymph node.

Search looks at these fields of each manifest entry:

| Searched | Not searched |
| --- | --- |
| `majorLabel` (and the older `tissueID`) | `channels`, because only some entries have them, so a stain name would give misleading results |
| `description` | `obsColumnsToKeep` |
| every `filterableMetadata` **key** and **value** (so `tissue type` matches `tissueType`) | `customColors` (obs column names and RGB values) |
| `nCells`, as shown on the card (`300`, `1.2M` and `300 cells` all match) | metadata values of exactly `Unknown`, which the cards also hide |
| `sampleInfo` labels and values | `segmentations` |
| the dataset key, when it is a readable name (`TIS05392-001-008_R1`). A random UUID key needs at least 8 characters typed. | `cellTypeHierarchy` |

To make a tissue easier to find, edit its `description`, `sampleInfo` or `filterableMetadata`
(see {doc}`manifest`). The other manifest fields are left out on purpose to keep results
relevant.

## The tissue image layer

The **Add channel** dropdown at the top of the image layer menu lists the image channels that
are not shown yet. Pick one to show it. Each shown channel has a visibility checkbox, color,
contrast and gamma controls, and an **×** to remove it. You can show up to six channels at once.
To add another after that, remove one first.

```{image} images/tissue-image-layer-usage.webp
:alt: The Tissue Image Layer panel with five channels shown and the contrast limits and gamma controls of CD45 open, beside the multichannel image
:width: 700px
```

If the tissue's manifest has [`channelGroups`](manifest.md#channel-groups), related channels
appear as one entry with the number of channels next to it, such as **Brightfield, 3 channels**.
Choosing it adds all of them. The entry is greyed out, with a "remove N channels" hint, when
there isn't room for all of its channels under the six-channel limit.

## The Cells layer

The cells icon in the sidebar opens the **Cells Layer** panel. This layer draws the tissue's
cell segmentation, one outline per cell, over the image. The icon is disabled for tissues
without cell outlines. The eye icon at the top of the panel hides or shows the layer.

```{image} images/cells-layer-usage.webp
:alt: The Cells Layer panel colored by a cluster annotation with label_L2 as the secondary annotation, its breakdown under each cluster, and the annotation heatmap open beside it
:width: 700px
```

**Segmentation.** If the tissue's manifest lists
[alternative segmentations](manifest.md#alternative-segmentations), a **Segmentation** dropdown
at the top lets you switch between them and the tissue's own outlines (**Xenium
segmentations**).

**Cell annotations.** Choose a column of the cell table in **Cell annotations** to color the
cells by it. Clear the field to remove the coloring.

- A **categorical** annotation, such as a cell type or cluster, gets a legend with one row per
  category. Each row has a checkbox to show or hide those cells, a color swatch to change the
  category's color, and a bar with its cell count and percentage. The header shows the
  annotation name and the number of cells shown. The icons next to it check or uncheck every
  category at once. An annotation with more than 100 categories can't be shown. The panel tells
  you and keeps the current annotation.
- If the manifest sets a [cell type hierarchy](manifest.md#cell-type-hierarchy), the legend
  groups categories under their parent. Click a group heading to collapse or expand it, or use
  the expand/collapse icon to do all groups at once.
- A **continuous** annotation, such as a score or a count, colors cells on a color scale
  (viridis, unless the manifest sets a different one for that column). Instead of a legend, the
  panel shows a histogram of the values and a color bar with the range.

**Secondary annotation.** After choosing a categorical annotation, you can pick a second
categorical column below it. It doesn't change the cell colors. Instead, each legend row shows a
thin bar of how that row's cells split across the second annotation. Click the row's arrow to
see the full list with counts.

**View heatmap** opens a heatmap next to the panel that shows every combination at once. Each
column is a category of the first annotation, in legend order, with a bar above it showing its
share of all cells. Each row is a category of the second annotation. A square's color is the
share of that column's cells (those with a secondary label) that have the row's label. **Scale
color to max value** (on by default) stretches the color scale to the largest share. The camera
icon downloads the heatmap as an image.

**View as.** Once the cells are colored, **Solid** fills each cell, **Outline** draws only
its edge, and **Points** draws each cell as a dot at its center.

The Transcripts layer can also color the cells, by one gene's expression or by a gene score (see
**View as** in the Transcripts layer). When it does, the Cells panel shows a notice saying what
the cells are colored by, and dims its own legend. Click **Undo** in the notice to go back to
your annotation, or **Turn off** if you hadn't chosen one. Choosing a cell annotation also turns
the gene coloring off.

The settings icon opens a second panel with:

- **Opacity** of the cells.
- **Line width** of the outlines, when viewing as Outline.
- **Point size** of the dots, when viewing as Points.
- **Resolution** of the outlines (not shown when viewing as Points). **Auto** is the default and is recommended: it sets the detail
  from the zoom level and only draws the cells in view. **Low**, **Medium** and **High** draw
  every cell at that level of detail. Choosing High for a tissue with more than 500,000 cells
  shows a warning, because it draws every outline in full and slows the viewer down.

## The Transcripts layer

Add genes with the **Genes** search box. You can also paste a list (separated by commas, spaces
or new lines, or a quoted Python list) to add every gene in it. Any names the panel doesn't have
are listed in a notice. Each selected gene is listed with its color, which you can change.

```{image} images/transcripts-layer-usage.webp
:alt: The Transcripts Layer panel with two genes drawn as points, the gene groups collapsed, and the Transcripts settings open beside it
:width: 700px
```

The dropdown lists genes A–Z. For tissues whose transcripts load by view (see [Transcript LOD
store](transcript-lod.md)), **Sort dropdown by** in the Transcripts settings can list them
by abundance instead, with the most common genes first. Search results keep that order. This
setting applies to every tissue and is remembered in your browser.

**View as** changes how the selected genes are drawn:

- **Points**: each transcript as a point.
- **Paired**: two genes blended on one grid.
- **Expression**: cells colored by one gene's expression.
- **Scores**: cells colored by a weighted score across the genes.

The color legends for Paired, Expression and Scores appear over the tissue, below the minimap.

The top of the menu stays in place while the gene list scrolls. This includes the gene count
with **New group** and **Clear all**, and, in Scores, the **Score genes as** choice and the
**Calculate gene scores**, **Bulk edit** and **Reset** buttons.

Expression and Scores color the cells, so the Cells layer must be shown. If it is hidden, the
Transcripts menu tells you and offers to show it. While either view is on, the Cells menu says
what is coloring the cells. Your cell annotation is kept and dimmed, not cleared: click
**Undo** there, or pick an annotation, to go back to it. The cell opacity, outline width and
resolution settings belong to the Cells layer, and also appear in the Transcripts settings for
these two views.

### Scale density by abundance

For tissues whose transcripts load by view (see [Transcript LOD store](transcript-lod.md)), the
Transcripts settings have a **Point budget**. This is how many points are drawn in view, shared
across the selected genes. When the genes have more transcripts in view than the budget allows,
the app draws a sample of each. At the deepest zoom, every transcript in view is shown.

By default, each gene gets an equal share of the budget, so a rare gene is still easy to see
when zoomed out. The downside is that genes with very different abundance look about equally
dense. In the example below, ACTA2 has about 200,000 transcripts and AQP9 about 3,800, but AQP9
looks far more common than it is:

```{image} images/scale-pt-density-off.png
:alt: ACTA2 and AQP9 with Scale density by abundance off; AQP9 points are spread evenly through the ACTA2 points
:width: 700px
```

Check **Scale density by abundance** to share the budget by how many transcripts each gene has
in view. Every gene then draws the same fraction of its transcripts, so a gene with 10 times the
transcripts looks 10 times as dense. With it on, the same view shows ACTA2 as the dominant gene
and AQP9 as the sparse one:

```{image} images/scale-pt-density-on.png
:alt: The same view with Scale density by abundance on; ACTA2 is much denser and AQP9 is sparse
:width: 700px
```

With this setting on, rare genes can look very sparse when zoomed out. Zoom in and more of their
points appear. The setting only makes a difference when the budget is the limit. It applies to
every tissue, is remembered in your browser, and is included in shared links.

### Gene groups

If the tissue's manifest has [`geneGroups`](manifest.md), the gene list is organized by group.
Each group has a header row showing how many of its genes are on, their total transcripts, and a
checkbox that turns all of the group's genes on or off. A dash in the checkbox means only some
are on. The group's selected genes are listed under the header with their counts. Its other
genes appear as **+ gene** chips, so you can add them one at a time. A gene that belongs to more
than one group is listed under each.

Genes you add that aren't in any group are collected in a last group, **Other genes**. It works
like the others: its checkbox turns all of its genes on or off, and a gene you turn off stays in
it as a chip. **Clear all** empties it.

Click a group's header to collapse it. A collapsed group shows a small bar of its genes' colors,
sized by transcript count, so you can still see what it contains. The button next to **Clear
all** collapses or expands every group at once. A group with genes turned on opens
automatically, unless you have collapsed or expanded it yourself. When a gene is shown on its
own (Points) or is coloring the cells (Expression), its group header gets the same blue
highlight and eye icon as the gene's row, so you can find the gene even with the group
collapsed. Groups marked `"active": true` in the manifest are turned on when the tissue opens,
unless you open a shared link, which uses its own genes.

#### Your own groups

**New group** (above the gene list) makes a group of your own. Give it a name, then add genes
with the same dropdown as the main **Genes** box: search and pick, or paste a list (separated by
commas, spaces or new lines, or a Python-style list) to add them all at once. The genes appear
as chips. Remove them one at a time, or all at once with **Clear genes**. A new group always
starts empty. Genes the panel doesn't have, for example from a preset made on another tissue,
stay in the group but are dimmed and counted as "not in this panel". A group can hold up to 500
genes, a name can be up to 60 characters, and you can make up to 25 groups per tissue.

```{image} images/transcripts-using-gene-groups-usage.webp
:alt: Making a gene group named T cell markers with four genes added as chips
:width: 400px
```

Your groups appear after the manifest's groups and work the same way: the checkbox turns all
their genes on or off, and they collapse. A group you just made opens so you can turn it on.
Hover over a group's header and click the pencil to rename it, change its genes or delete it.
Deleting a group keeps its genes turned on and moves them to **Other genes**. Your groups also
appear in the UMAP menu, but you can only edit them in the Transcripts menu.

Groups are kept for each tissue while the page is open. To keep them longer, save a view, make a
preset or copy a share link. All three save the groups by gene name. A preset applied to another
tissue brings its groups along, and any genes that tissue doesn't have show as "not in this
panel".

Opening a share link or applying a preset reloads the tissue with the groups it contains,
replacing any you made. If it has no groups, the tissue is left with none, so save a view first
if you want to keep yours.

## Selecting cells with the lasso

The lasso icon in the sidebar (below the line that separates it from the data layers and the
UMAP) opens the **Lasso Select** panel. Click **Draw lasso**, then drag on the tissue to draw a
region. When you let go, every drawn cell whose center is inside the region is selected. The
outline stays on the tissue so you can pan and zoom around it. Press `Esc` while dragging to
cancel. Drawing turns off after each lasso, so click **Draw lasso** again to draw another. A new
lasso replaces the previous selection. Cells that have no value in the Cells layer's annotation
aren't drawn, so the lasso skips them too. The settings icon at the top of the panel opens a
second panel where you can change the lasso's color (white by default).

```{image} images/lasso-tool-usage.webp
:alt: The Lasso Select panel with 2,762 cells selected and their cell types charted, the lasso settings open, and the lasso outline on the tissue
:width: 700px
```

The panel shows how many cells are selected. You can **copy** their barcodes to the clipboard or
**download** them as a `.csv` file, with one `cell_id` per row in table order. Barcodes come
from the cell table's obs index: `cells/obs` in the app's own format, or `tables/<table>` in a
SpatialData store. The tool needs the Cells layer, so it is disabled for tissues without cell
outlines. Barcodes are only available when the table has one row per drawn cell. An
[alternative segmentation](manifest.md#alternative-segmentations) with a different number of
cells doesn't meet this.

Below the count, which also shows the selection's percentage of all cells, three views chart
what the lasso selected: **Cells**, **Genes** and **Density**. They use what is selected in the
other layers. A line under the switch describes the current view.

- **Cells:** with a categorical annotation chosen in the Cells layer, one bar per category in
  the selection, largest first, titled with the annotation name. Each bar shows its count and
  its percentage of the selected cells, in the Cells layer's colors. With a continuous
  annotation, this view shows a histogram of the selected cells' values instead. It uses the
  whole tissue's range and the Cells layer's color scale (shown below it), so you can see where
  the selection falls compared to the whole tissue.
- **Genes:** with genes chosen in the Transcripts layer, one bar per gene showing how many of
  its transcripts are inside the lasso, in the gene's color. Counts use the points the layer has
  loaded, so they follow its quality-score cutoff. A gene with more points than the layer's point
  cap is marked with `~`, because its count is estimated from the points loaded.
- **Density:** a density map of one gene inside the lasso. Pick the gene from the selector. If
  no genes are chosen in the Transcripts layer, the view asks you to add some first. The lasso is
  covered with a grid of squares, and each square is colored (viridis) by how many of the gene's
  transcripts fall in it. Squares with none are dark purple, so a gene with low expression still
  stands out. The color scale runs from the lasso's lowest square to its highest, so it shows
  local differences. The histogram shows the same squares ("Transcripts per square") in the same
  colors. These counts come from the transcript points, not from the cell table's expression
  values, which are normalized across the whole tissue. As in the Genes view, a gene over the
  point cap is estimated from the points loaded and marked with `~`. The density map is only
  drawn while the Lasso panel is open on this view.

## Gradient tool

The **Gradient tool** icon (an elevation profile, below the lasso) opens the **Gradient tool**
panel. It charts one gene's expression, or the cell types (see below), against distance along a
line you draw on the tissue. The panel is available for any tissue with cells. Once a line is drawn, the panel lists the genes you added in
the **Transcripts** layer, grouped the same way as in the UMAP menu. Click a gene to chart it.
The first gene is chosen to start. If you haven't added any genes, the panel asks you to add some
and has a button that opens the Transcripts menu. You can still draw a line before adding genes.

Gene charts read each cell's value from the tissue's count matrix. They need a Transcripts layer
and a dense or CSC count matrix. If either is missing, **Genes** is turned off. You can
still chart cell types.

```{image} images/expression-gradient-usage.webp
:alt: The Gradient tool panel charting MYH11 along a three-point line: the band of included cells around the line and the chart beside it, with the settings open
:width: 700px
```

Click **Draw line**, at the top of the panel, then click on the tissue to place points. Click
**How to use this tool**, under the button, to show or hide these steps, along with the current
band width and bin size (they start hidden). A line can have **up to 5 points**: two make a straight line, and more let it follow a curve. The line finishes when you
place the fifth point. To finish with fewer, double-click or press `Enter`. `Backspace` removes
the last point and `Esc` cancels the line. While you draw, a label next to the cursor counts the
points, and the band of cells the line will include is shown. A new line replaces the old one,
and the trash icon removes it. The line is not saved in saved views, share links or presets, so
draw it again after opening one. Its width and chart settings stay with the tissue until you
reload the page.

**Band width**, in the panel's settings (the gear), sets the width of the band around the line, in
µm (up to 500 µm). Every drawn cell whose center is inside the band is included. A dashed outline
marks the band's edges, and an axis across its start is labeled with its width. **How to use this
tool** states the band width and bin size, with a link to the settings where they are changed. At bends the band is rounded, so no cell
is counted twice. At the two ends of the line the band is cut straight across. The panel shows how
many cells are in the band and the line's length, as its **distance** in µm. You can **download** the results as a `.csv`
file with each bin's start and end in µm, its cell count, and the gene's mean and standard error.

The chart is drawn on the tissue next to the line, on a semi-transparent background. It follows the
line around its bends and scales with the tissue as you zoom. The X axis is **distance along the
line (µm)**, from the first point (marked **A**) to the last (**B**). The Y axis is the gene's
**expression**: the average across the cells in each distance bin. A shaded band shows ±1 standard
error, and there is a gap where a bin has no cells. The curve uses the gene's color from the
Transcripts layer. Thin grid lines mark each bin's edges across the band and the chart, so you can
see which cells fall in which bin. If the line has a tight bend, the chart is drawn smaller so it
doesn't overlap itself.

### Cell types along the line

Switch the toggle below **Draw line** from **Genes** to **Cell types** to chart the annotation
selected in the **Cells** layer instead of a gene. You don't need to add any genes for this mode.
If no annotation is selected, the panel asks you to pick one and has a button that opens the
Cells menu. The chart uses the same line, band, bins and settings as the gene chart. Switching
back and forth keeps the line.

For a categorical annotation, such as cell type, each bin shows the share of its cells in each
category. The categories use the Cells layer colors. **Cell type chart** in the panel's settings
switches between two views:

- **Lines** (the default): one line per category, on a scale up to the largest share.
- **Stacked**: stacked areas that fill each bin to 100%.

Cells with no label are counted as **Unlabeled** (gray), so the shares in a bin always add up to
all of its cells. Cells hidden in the Cells layer are not counted. The panel lists the categories
in the band, largest share first, with their cell count and share of the whole band, drawn like
the Cells layer legend. Unlabeled cells are always listed last. Uncheck a category to leave its
line, or its part of the stack, out of the chart. The categories still shown stay where they were
and on the same scale. The icon above the checkboxes checks or unchecks every category at once.
The download always has every category: each bin's start and end, its cell count, and one count
column per category, plus `unlabeled_count`.

A continuous annotation, such as a score, is charted like a gene: the mean in each bin with
±1 standard error. Its download has the same columns as a gene's.

In the panel's settings, the first group changes what is plotted:

- the band width, in µm (50 µm by default, up to 500 µm)
- the bin size (25 µm by default, from 2 to 250 µm)
- the cell type chart style (lines or stacked)

Below a thin line, the second group changes only how the chart looks:

- grid lines at each bin edge, across the band and the chart (on by default)
- which side of the line the chart is on
- the line color
- the color of the band's dashed outline (white by default)
- the color of the chart's axes and labels (white by default, and the text keeps a contrasting
  outline)
- the chart background color and opacity (black at 75% by default)

The help menu (the `?` in the header) also describes this tool.

Expression values are read one gene at a time from the cell table's expression matrix (`X`),
which must be **dense or CSC**. If `X` is CSR, or there is no `X`, **Genes** is turned off. Cell types can still be charted. To chart genes, convert `X` to CSC (in
anndata, `adata.X = adata.X.tocsc()`). Gene charts also need the Transcripts layer for their gene
list. Like the lasso, the tool needs cell outlines, is disabled on phones, and only includes cells
the Cells layer draws.

## Presets

A preset saves how you've set up a tissue so you can apply the same setup to any other tissue.
It saves:

- the image channels shown, with their colors, gamma and (optionally) contrast limits
- the cell annotation, with its hidden categories, colors and display settings
- the selected genes and how they are drawn
- which layers are shown
- the UMAP: whether it is open, its point size and what it is colored by

It doesn't save the zoom and position or the segmentation, since those are specific to one
tissue.

Open **Presets** in the sidebar (the last icon, below the gradient tool), type a name and
click **Save current settings**. Saving with an existing name replaces that preset. Uncheck
**Include contrast limits** to leave them out. Contrast limits are absolute intensity values, so
they only suit tissues imaged the same way. A preset without them leaves each tissue's own
contrast as it is. Included limits are applied exactly as saved.

```{image} images/presets-usage.webp
:alt: The Presets panel with one saved preset listing its image, cells and genes settings
:width: 700px
```

**Apply** reloads the tissue with the preset's settings. Channels are matched by name. Anything
the tissue doesn't have (a channel, the annotation, a category or a gene) is listed in a warning,
and everything else is applied. If none of the preset's channels are present, the tissue keeps
its own channels. Applying a preset never closes an open UMAP: a preset saved with the UMAP
closed leaves it as it is. Your lasso selection, its chart and the open sidebar panel are
restored after the reload.

Presets are saved in your browser, up to 50. They are also listed in the gallery, from the
presets button next to saved views in the search bar, where you can review and delete them.

## URL query parameters

| Parameter | Effect |
| --- | --- |
| `?tissuePageSize=<n>` | Cards per page. The default is `15` and the maximum is `200`. Values that aren't a positive whole number are ignored. Only read when the page first loads. |
| `?share=<blob>` | Opens a shared view directly. The share dialog creates this, and it is removed from the URL once the page loads. |

## App version

The app version is shown in the bottom left of the viewer.

## Documentation and source links

The header has links to this documentation and to the GitHub repository, on both the landing
page and the viewer. Clicking the Allen Institute logo opens SpaceLab's page on the Allen
Immunology apps site. All three open in a new tab. On phones, the viewer hides them to make room for
its buttons.
