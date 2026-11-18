# Using the app

## Finding a tissue on the landing page

The landing page shows **15 tissue cards per page** and only requests the
thumbnails for the page you are on, so a set with hundreds of tissues stays fast.
Two floating bubbles sit over the grid: the search box at the top and, at the
bottom, the pager and result count — `|< < 1 2 3 4 > >| | 1–15 of 214 tissues`.
On a single-page result set the pager drops out and the bubble keeps just the
count (`3 of 100 tissues`).

The filter chips and saved views live in side panels that start **closed**; both
open from icons beside the search field. The filter icon carries a badge with the
number of active filters, so a closed panel can never hide one. On phones the
panels open as drawers over the cards.

### Search and filters

The search box and the filter chips both apply to the **whole tissue set**, not
just the visible page, and they compose (chips AND search). The field's ✕, or
`Escape`, clears the term.

Search is case-insensitive and token-AND: every whitespace-separated word must
match somewhere, in any order, so `node lymph` finds a Lymph Node.

Search covers, per manifest entry:

| Searchable | Not searchable |
| --- | --- |
| `majorLabel` (and legacy `tissueID`) | `channels` — present on only some entries, so a stain name would give misleading hit counts |
| `description` | `obsColumnsToKeep` |
| every `filterableMetadata` **key** and **value** (so `tissue type` matches `tissueType`) | `customColors` (obs column names and RGB values) |
| `nCells`, as the rendered chip text (`300`, `1.2M` and `300 cells` all match) | metadata values of exactly `Unknown`, which the cards hide too |
| `sampleInfo` labels and values | `segmentations` |
| the dataset key, when a human named it (`TIS05392-001-008_R1`); a random UUID key needs at least 8 characters typed | `cellTypeHierarchy` |

So editing a tissue's `description`, `sampleInfo` or `filterableMetadata` (see
{doc}`manifest`) is what makes it findable — the other manifest fields are
deliberately excluded to keep results clean.

## The tissue image layer

The **Add channel** dropdown at the top of the image layer menu lists the image channels that
are not on screen yet. Pick one to show it. Each displayed channel has its own visibility
checkbox, color, contrast and gamma controls, and an **×** to remove it. Up to six channels can
be displayed at once; when the limit is reached, remove one before adding another.

If the tissue's manifest has [`channelGroups`](manifest.md#channel-groups), related channels are
offered as one entry with the number of channels beside it, such as **Brightfield, 3 channels**.
Choosing it adds all of them together. An entry is greyed out, with a "remove N channels" hint,
while there is not enough room under the six-channel limit.

## The Transcripts layer

Add genes with the **Genes** search box, or paste a list (commas, spaces, new lines or a quoted
Python list) to add every gene the panel has; names it lacks are listed in a notice. Each selected
gene is listed with its color, which you can change.

The dropdown lists genes A–Z. For tissues whose transcripts stream by viewport (see [Transcript
LOD store](transcript-lod.md)), **Sort genes** in the Transcripts settings can list them by
abundance instead, most transcripts in the tissue first; search results keep that order. The
choice applies to every tissue and is remembered in this browser.

**View as** switches how the selected genes are drawn: **Points** (the transcripts themselves),
**Paired** (two genes blended on one grid), **Expression** (cells colored by one gene's per-cell
expression) or **Scores** (cells colored by a weighted score across the genes). The color
legends for Paired, Expression and Scores float over the tissue, just below the minimap.

The gene count and **New group** / **Clear all** row, and in Scores the **Score genes as** choice
and the **Calculate gene scores**, **Bulk edit** and **Reset** controls, stay at the top of the
menu. Only the list of genes scrolls under them.

Expression and Scores color the Cells layer's polygons, so they need the Cells layer shown; if
it is hidden, the Transcripts menu says so and offers to show it. While they're on, the Cells
menu says what is coloring the cells, and your cell annotation is kept, dimmed, rather than
cleared: **Undo** there (or picking an annotation) returns to it. The polygon
opacity, outline width and resolution are the Cells layer's, and are also in the Transcripts
settings for these two views.

### Scale density by abundance

For tissues whose transcripts stream by viewport (see [Transcript LOD
store](transcript-lod.md)), the Transcripts settings have a **Point budget**: how many points are
drawn in view, shared by the selected genes. When the genes have more transcripts in view than the
budget, the app draws a sample of each, and at the deepest zoom every transcript in view is shown.

By default each gene gets an equal share of the budget, so a rare gene stays easy to see in a
zoomed-out view. The catch is that genes of very different abundance look about equally dense. Below,
ACTA2 has about 200,000 transcripts and AQP9 about 3,800, yet AQP9 looks far more common than it is:

```{image} images/scale-pt-density-off.png
:alt: ACTA2 and AQP9 with Scale density by abundance off; AQP9 points are spread evenly through the ACTA2 points
:width: 700px
```

Tick **Scale density by abundance** to share the budget by each gene's transcripts in view
instead. Every gene draws the same fraction of its transcripts, so a gene with 10x the transcripts
looks 10x as dense. With it on, the same view shows ACTA2 dominating and AQP9 as the sparse gene it is:

```{image} images/scale-pt-density-on.png
:alt: The same view with Scale density by abundance on; ACTA2 is much denser and AQP9 is sparse
:width: 700px
```

Rare genes can get very sparse when zoomed out with it on; zoom in and their points fill in as the
budget allows. The setting only changes views where the budget is the limit. It applies to every
tissue and is remembered in this browser across sessions, and shared links carry it.

### Gene groups

If the tissue's manifest has [`geneGroups`](manifest.md), the gene list is organized by group. Each
group has one header row showing how many of its genes are on, their total transcripts, and a
checkbox that turns all of its genes on or off in one click (a dash means only some are on). The
group's selected genes are listed under the header with their counts. Its other genes are offered
as **+ gene** chips, so you can add them back one by one. A gene in more than one group is listed
under each.

Genes you add that are in no group are collected in a last group, **Other genes**, which works like
the others: its checkbox turns all of them on or off, and a gene you turn off stays in it as a chip.
**Clear all** empties it.

Click a group's header to fold it. A folded group keeps a small bar of its genes' colors, sized by
their transcript counts, so you can still see its makeup. The button beside **Clear all** folds or
expands every group at once. A group opens when it has genes on, until you fold or expand it
yourself. When a gene in a group is shown alone (Points) or coloring the cells (Expression), the
group's header takes the same blue highlight and eye icon as that gene's row, so you can still find
the gene after folding the group. Groups marked `"active": true` in the manifest are already on when
the tissue opens, unless you open a shared link, which restores its own genes.

#### Your own groups

**New group** (above the gene list) makes a group of your own. Give it a name, then add its genes
with the same dropdown as the main **Genes** field: search the panel and pick, or paste a list
(commas, spaces or new lines between genes, or a Python-style list) to add them all at once. The
genes appear as chips you can remove, or clear all at once with **Clear genes**. A new group always
starts with no genes. Genes the panel doesn't have (from a preset made in another tissue) stay in
the group, shown dimmed, and are counted as "not in this panel". A group holds up to 500 genes,
names are up to 60 characters, and you can make up to 25 groups per tissue.

Your groups follow the manifest's, and work like them: the checkbox turns all of their genes on or
off, and they fold. A group you just made opens, ready to turn on. Hover a group's header and click
the pencil to rename it, change its genes or delete it. Deleting a group leaves its genes on; they
move to **Other genes**. The UMAP menu lists your groups too, but you can only edit them in the
Transcripts menu.

Groups are kept for each tissue while the page is open. To keep them, save a view, make a preset or
copy a share link: all three carry the groups, by gene name. A preset applied to another tissue
brings its groups along, and any gene that tissue lacks shows as "not in this panel".

Opening a share link or applying a preset reloads the tissue with the groups it carries, in place of
any you made before. One that carries no groups leaves the tissue with none, so save a view first
if you want to keep yours.

## Selecting cells with the lasso

The lasso icon at the bottom of the sidebar rail (below the divider that separates
it from the three data layers) opens the **Lasso Select** panel. Click **Draw lasso**
to arm the tool, then drag on the tissue to draw a region; on release, every drawn cell
whose center falls inside it is selected and the outline stays on the tissue so you
can pan and zoom around it. Press `Esc` mid-drag to abandon a lasso. Drawing turns
off after each lasso, so click **Draw lasso** again to draw another (a new lasso
replaces the previous selection). A cell with an outline but no value in the Cells layer's
annotation is not drawn, so the lasso skips it too. The settings icon at the top of the panel opens a second sidebar,
like the other layers, where you can change the lasso's color (white by default).

The panel reports how many cells were selected and can **copy** their barcodes to
the clipboard or **download** them as a `.csv` (one `cell_id` per row, in table
order). Barcodes come from the cell table's obs index — `cells/obs` in the app's
own format, `tables/<table>` in a SpatialData store. The tool needs the cells layer,
so it is disabled for tissues without cell outlines. Barcodes are only offered when
the table has one row per drawn outline, which an
[alternative segmentation](manifest.md#alternative-segmentations) with a different
cell count does not.

Under the count, which also shows the selection's share of the tissue's cells, three views,
**Cells**, **Genes** and **Density**, chart what the lasso caught, following what is selected in
the other layers. A line under the switch says what the chosen view shows:

- **Cells:** with a categorical annotation chosen in the Cells layer, one bar per
  category present in the selection (titled with the annotation), sorted largest
  first, each showing its count and its share of the selected cells. Bars use the Cells layer's colors.
  With a continuous annotation, the view instead shows a histogram of the selected
  cells' values. It is binned over the whole tissue's range and coloured with the
  Cells layer's own colour scale (shown beneath it), so you see where the selection
  sits on the global scale.
- **Genes:** with genes chosen in the Transcripts layer, one bar per gene with
  the number of its transcripts inside the lasso, in the gene's color. Counts use
  the points the layer has loaded, so they follow its quality-score cutoff. A gene
  with more points than the layer's point cap is shown with a `~`: its count is
  scaled up from the points loaded.

- **Density:** a localized density map of one gene inside the lasso, for any gene chosen
  in the Transcripts layer (pick which one from the selector; with none chosen the view
  asks you to add some first). A grid of squares is laid over the lasso, and each square
  is coloured, in viridis, by how many of the gene's transcripts fall in it, fully
  opaque; squares with none take the darkest purple, so a lowly expressed gene still
  reads against its empty surroundings. The scale is the lasso's own,
  from its quietest to its busiest square, so it shows what is happening *locally*. The
  histogram is the distribution of those same squares ("Transcripts per square"), in the
  same colours. These are counted from the transcript points themselves, not read from
  the cell table's expression, which is normalised across the whole tissue. As with the
  Genes view, a gene over the point cap is scaled up from the points loaded and
  shown with a `~`. The density map is drawn only while the Lasso panel is open on this view.

## Expression gradient

The line icon under the lasso opens the **Expression Gradient** panel, which charts one
gene's per-cell expression against distance along a line you draw on the tissue. The
panel lists the genes added in the **Transcripts** layer, grouped like the UMAP's list;
click one to chart it (the first is chosen to start). With no genes added, the panel
says to add some there first and offers a button that opens the Transcripts menu.

Click **Draw line**, then click on the tissue to place points. A line has **at most 5
points**: two make a straight line, more follow a curve. Placing the fifth point
finishes the line; double-click or press `Enter` to finish with fewer. `Backspace` takes
back the last point and `Esc` abandons the line. While drawing, a label by the cursor
counts the points and the band of cells the line will take is previewed. A new line
replaces the previous one; the bin icon removes it. The line itself is not kept in saved
views, share links or presets (its width and chart settings stay with the tissue for the
session), so draw it again after opening one.

**Width** sets the band around the line: in **µm** (up to 100 µm) or in **cells** (up
to 10), where a cell is the tissue's average cell size. Every drawn cell whose center
lies inside the band is included; at a bend the band is rounded, so no cell is counted
twice, and it is cut square at the line's two ends. The panel reports how many cells
the band holds and the line's length, and can **download** the gradient as a `.csv`
(each bin's start and end in µm, its cell count, and the gene's mean and standard
error).

The chart is drawn on the tissue beside the line, on a translucent backdrop, and
follows the line through its bends; it scales with the tissue as you zoom. Its X axis
is **distance along the line (µm)** from the first point (marked **A**) to the last
(**B**), and its Y axis is the gene's **expression**: the mean over the cells in each
distance bin, with a shaded band of ±1 standard error, and a gap where a bin has no
cells. The curve takes the gene's Transcripts color. A tight bend shrinks the chart so
it never folds over itself. In the panel's settings you can change the line's color,
the color of the chart's axes and labels (white by default; the text keeps a contrasting
outline), the chart background's color and opacity (black at 47% by default), put the
chart on the other side of the line, and set the bin size (10 µm by default). The help
drawer (the `?` in the header) also describes the tool.

Expression is read from the cell table's per-cell matrix (`X`), one gene at a time,
which needs a **dense or CSC** `X`. With a CSR `X`, or none at all, the line icon is
disabled and its tooltip says why; rewrite `X` as CSC (in anndata,
`adata.X = adata.X.tocsc()`) to use it. Like the lasso, the tool needs cell outlines, is
disabled on phones, and only takes cells the Cells layer draws. It also needs the
Transcripts layer, which lists its genes, so it is disabled for tissues without
transcriptomic data.

## Presets

A preset saves how you've set a tissue up so you can apply it to any other tissue: the
displayed image markers with their colors, gamma and (optionally) contrast limits, the cell
annotation with its hidden categories, colors and display settings, the selected genes and
how they're drawn, which layers are shown, and the UMAP pane (where it is open, its point size
and its color-by). It does not save the camera position or the segmentation, which belong to one
tissue.

Open **Presets** in the sidebar (under the lasso), type a name and click **Save current
settings**. Saving under an existing name replaces that preset. Untick **Include contrast
limits** to leave them out: they are absolute intensities, so they only suit tissues imaged
the same way, and a preset without them leaves each tissue's own contrast alone. Included
limits are applied exactly as saved.

**Apply** reloads the tissue with the preset's settings. Markers are matched by
channel name. Anything the tissue doesn't have (a marker, the annotation, a category or a
gene) is listed in a warning, and the rest is applied; if none of the preset's markers are
present, the tissue keeps its own image channels. Applying never closes an open UMAP (a preset
saved with it closed leaves it where it is), and your lasso selection, its chart and the open
sidebar panel come back after the reload.

Presets are kept in this browser (up to 50). The gallery lists them too, from the presets
button next to saved views in the search bar, where they can be reviewed and deleted.

## URL query parameters

| Param | Effect |
| --- | --- |
| `?tissuePageSize=<n>` | Cards per page. Default `15`, clamped to `200`; anything that is not a positive integer is ignored. Read once on the initial navigation. |
| `?share=<blob>` | Opens a shared view directly (written by the share dialog; stripped from the URL on load). |

## App version

The app version is shown in the bottom-left of the viewer.
