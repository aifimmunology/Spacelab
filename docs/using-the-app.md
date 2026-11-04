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

The **Add marker** dropdown at the top of the image layer menu lists the image channels that
are not on screen yet. Pick one to show it. Each displayed marker has its own visibility
checkbox, color, contrast and gamma controls, and an **×** to remove it. Up to six markers can
be displayed at once; when the limit is reached, remove one before adding another.

If the tissue's manifest has [`channelGroups`](manifest.md#channel-groups), related channels are
offered as one entry with the number of channels beside it, such as **Brightfield, 3 channels**.
Choosing it adds all of them together. An entry is greyed out, with a "remove N markers" hint,
while there is not enough room under the six-marker limit.

## The Transcripts layer

Add genes with the **Genes** search box, or paste a list (commas, spaces, new lines or a quoted
Python list) to add every gene the panel has; names it lacks are listed in a notice. Each selected
gene is listed with its color, which you can change.

**View as** switches how the selected genes are drawn: **Points** (the transcripts themselves),
**Paired** (two genes blended on one grid), **Expression** (cells colored by one gene's per-cell
expression) or **Scores** (cells colored by a weighted score across the genes). The color
legends for Paired, Expression and Scores float over the tissue, just below the minimap.

### Gene groups

If the tissue's manifest has [`geneGroups`](manifest.md), a **Gene groups** section appears under the
search box. Each group has a checkbox that turns all of its genes on or off in one click (a dash
means only some are on). Click a group's name to expand it and toggle its genes one by one, and click
**Gene groups** to fold the whole section away. The selected genes are listed under their group, with
any genes in no group last. Groups marked `"active": true` in the manifest are already on when the
tissue opens, unless you open a shared link, which restores its own genes.

## Selecting cells with the lasso

The lasso icon at the bottom of the sidebar rail (below the divider that separates
it from the three data layers) opens the **Lasso Select** panel. Click **Draw lasso**
to arm the tool, then drag on the tissue to draw a region; on release, every cell
whose center falls inside it is selected and the outline stays on the tissue so you
can pan and zoom around it. Press `Esc` mid-drag to abandon a lasso. Drawing turns
off after each lasso, so click **Draw lasso** again to draw another (a new lasso
replaces the previous selection). The settings icon at the top of the panel opens a second sidebar,
like the other layers, where you can change the lasso's color (white by default).

The panel reports how many cells were selected and can **copy** their barcodes to
the clipboard or **download** them as a `.csv` (one `cell_id` per row, in table
order). Barcodes come from the cell table's obs index — `cells/obs` in the app's
own format, `tables/<table>` in a SpatialData store. The tool needs the cells layer,
so it is disabled for tissues without cell outlines. Barcodes are only offered when
the table has one row per drawn outline, which an
[alternative segmentation](manifest.md#alternative-segmentations) with a different
cell count does not.

Under the count, three tabs, **Cells**, **Transcripts** and **Expression**, chart what the lasso caught,
following what is selected in the other layers:

- **Cells:** with a categorical annotation chosen in the Cells layer, one bar per
  category present in the selection (titled with the annotation), sorted largest
  first, each showing its count and its share of the selected cells. Bars use the Cells layer's colors.
  With a continuous annotation, the tab instead shows a histogram of the selected
  cells' values. It is binned over the whole tissue's range and coloured with the
  Cells layer's own colour scale (shown beneath it), so you see where the selection
  sits on the global scale.
- **Transcripts:** with genes chosen in the Transcripts layer, one bar per gene with
  the number of its transcripts inside the lasso, in the gene's color. Counts use
  the points the layer has loaded, so they follow its quality-score cutoff. A gene
  with more points than the layer's point cap is shown with a `~`: its count is
  scaled up from the points loaded.

- **Expression:** a localized density map of one gene inside the lasso, for any gene chosen
  in the Transcripts layer (pick which one from the selector; with none chosen the tab
  asks you to add some first). A grid of squares is laid over the lasso, and each square
  is coloured, in viridis, by how many of the gene's transcripts fall in it, fully
  opaque; squares with none take the darkest purple, so a lowly expressed gene still
  reads against its empty surroundings. The scale is the lasso's own,
  from its quietest to its busiest square, so it shows what is happening *locally*. The
  histogram is the distribution of those same squares ("Transcripts per square"), in the
  same colours. These are counted from the transcript points themselves, not read from
  the cell table's expression, which is normalised across the whole tissue. As with the
  Transcripts tab, a gene over the point cap is scaled up from the points loaded and
  shown with a `~`. The density map is drawn only while the Lasso panel is open on this tab.

## URL query parameters

| Param | Effect |
| --- | --- |
| `?tissuePageSize=<n>` | Cards per page. Default `15`, clamped to `200`; anything that is not a positive integer is ignored. Read once on the initial navigation. |
| `?share=<blob>` | Opens a shared view directly (written by the share dialog; stripped from the URL on load). |

## App version

The app version is shown in the bottom-left of the viewer.
