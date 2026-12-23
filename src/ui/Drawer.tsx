import * as React from 'react';
import { Drawer, IconButton, Box, Typography, Link, Divider, Stack } from '@mui/material';
import { Icon } from '@iconify/react';
import { DOCS_URL, ICON_HEIGHT } from '../config/constants';
import { frostedPaper } from './frostedPanel';

type LayerSectionProps = {
  icon: string;
  title: string;
  children: React.ReactNode;
};

function LayerSection({ icon, title, children }: LayerSectionProps) {
  return (
    <Stack spacing={0.5}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <Icon icon={icon} width={ICON_HEIGHT} height={ICON_HEIGHT} />
        <Typography variant="subtitle1" sx={{ fontWeight: 'bold' }}>
          {title}
        </Typography>
      </Stack>
      <Typography variant="body2">{children}</Typography>
    </Stack>
  );
}

function TissueViewerHelp({
  cellsAvailable,
  transcriptsAvailable,
  canConnectDataSource,
}: {
  cellsAvailable: boolean;
  transcriptsAvailable: boolean;
  canConnectDataSource: boolean;
}) {
  return (
    <>
      <Typography variant="body2" color="text.secondary">
        Use the icon buttons in the top header and left sidebar to control the viewer. Hover over
        each icon to see a message with its function.
      </Typography>

      <Stack spacing={2.5} sx={{ mt: 2, flexGrow: 1 }}>
        <LayerSection icon="material-symbols-light:grid-view-outline-rounded" title="Gallery">
          Return to the tissue selection screen to browse and load a different tissue.
        </LayerSection>

        <LayerSection icon="material-symbols-light:download" title="Download Image">
          Download the current view as an image, including the color legends for the active layers.
        </LayerSection>

        <LayerSection icon="material-symbols-light:link" title="Share View">
          Copy a shareable link that reproduces the current view — the selected tissue, all layer
          settings, the UMAP pane, and the current zoom and position.
        </LayerSection>

        <LayerSection icon="material-symbols-light:bookmark-outline" title="Save View">
          Save the current view (with a thumbnail) to your browser to revisit later. Saved views
          appear in the "Saved views" panel on the tissue selection screen, where you can reopen or
          delete them; up to 10 are kept before the oldest are overwritten.
        </LayerSection>

        <LayerSection icon="material-symbols-light:library-add-outline-rounded" title="Presets">
          Save the markers, cell annotation, genes and layers you've set up under a name, then apply
          them to any tissue from the Presets panel in the sidebar. Anything a tissue doesn't have
          is listed in a warning.
        </LayerSection>

        <LayerSection icon="material-symbols-light:image-outline" title="Tissue Image Layer">
          The base layer consists of a multi-channel tissue image. Use the Tissue Image Layer
          controls to toggle channel visibility and set contrast limits.
        </LayerSection>

        {cellsAvailable && (
          <LayerSection icon="material-symbols-light:scatter-plot-outline" title="Cells Layer">
            Algorithmically-determined polygons representing cell boundaries are overlaid on top of
            the tissue image layer. Use the cells layer controls to modify the polygons.
          </LayerSection>
        )}

        {transcriptsAvailable && (
          <LayerSection icon="material-symbols-light:genetics" title="Transcripts Layer">
            Transcripts are plotted on the top layer as individual points or as a density map. Use
            the transcript layer controls to modify the transcript display.
          </LayerSection>
        )}

        {cellsAvailable && (
          <LayerSection icon="material-symbols-light:lasso-select-rounded" title="Lasso Select">
            Draw a region on the tissue to select the cells inside it. See what the selection holds
            and download its cell barcodes.
          </LayerSection>
        )}

        {cellsAvailable && (
          <LayerSection
            icon="material-symbols-light:elevation-outline-rounded"
            title="Gradient tool"
          >
            Draw a line on the tissue to chart how a gene's expression changes along it, or how the
            cell types do. The chart is drawn beside the line, from the cells within a width you
            choose.
          </LayerSection>
        )}

        {canConnectDataSource && <ConnectDataSourceHelp />}
      </Stack>
    </>
  );
}

// Shown on every screen, since the header's data source icon (which opens this same flow) is
// too. Both are hidden when the manifest sets allowCloudConnect to false.
function ConnectDataSourceHelp() {
  return (
    <LayerSection icon="material-symbols-light:database-outline" title="Connect a Data Source">
      Click the data barrel icon in the header and paste a link to a cloud storage folder containing
      a tissue-set-manifest.json. Google Cloud Storage and Amazon S3 are both supported. Read the{' '}
      <Link href={`${DOCS_URL}getting-started.html`} target="_blank" rel="noopener noreferrer">
        docs
      </Link>{' '}
      to prepare your data.
    </LayerSection>
  );
}

function TissueGalleryHelp({ canConnectDataSource }: { canConnectDataSource: boolean }) {
  return (
    <>
      <Typography variant="body2" color="text.secondary">
        Browse the available tissues and select one to open the interactive viewer. From here you
        can:
      </Typography>

      <Stack spacing={2.5} sx={{ mt: 2, flexGrow: 1 }}>
        <LayerSection icon="material-symbols-light:filter-list-rounded" title="Filter Tissues">
          Use the metadata chips to the left of the page to narrow the gallery. Click a chip to
          apply a filter and click it again to clear it.
        </LayerSection>

        <LayerSection icon="material-symbols-light:dashboard-outline" title="Tissue Cards">
          Each card shows a thumbnail along with high-level metadata for a tissue. Scroll through
          the cards to explore the available datasets.
        </LayerSection>

        <LayerSection icon="material-symbols-light:open-in-new" title="Load a Tissue">
          Click "Load Tissue" on a card to open it in the viewer, where you can explore the
          available data for the selected tissue.
        </LayerSection>

        <LayerSection icon="material-symbols-light:bookmarks-outline" title="Saved views">
          Views you saved with the bookmark button in the viewer appear in a panel on the right,
          each with a thumbnail. Click a saved view (or its load icon) to reopen it exactly as you
          left it, or the trash icon to delete it.
        </LayerSection>

        <LayerSection icon="material-symbols-light:library-add-outline-rounded" title="Presets">
          Presets you saved in the viewer are listed from the button next to saved views. Review or
          delete them here; open a tissue to apply one.
        </LayerSection>

        {canConnectDataSource && <ConnectDataSourceHelp />}
      </Stack>
    </>
  );
}

export default function InfoDrawer({
  isTissueSelected,
  cellsAvailable,
  transcriptsAvailable,
  canConnectDataSource,
}: {
  isTissueSelected: boolean;
  cellsAvailable: boolean;
  transcriptsAvailable: boolean;
  canConnectDataSource: boolean;
}) {
  const [open, setOpen] = React.useState(false);

  const toggleDrawer = (newOpen: boolean) => () => {
    setOpen(newOpen);
  };

  return (
    <>
      <IconButton
        sx={{ color: 'white', p: { xs: 0.75, sm: 1 } }}
        onClick={toggleDrawer(true)}
        aria-label="Help"
      >
        <Icon icon="material-symbols-light:help-outline" height={ICON_HEIGHT} />
      </IconButton>

      <Drawer
        anchor="right"
        open={open}
        onClose={toggleDrawer(false)}
        slotProps={{
          // Same frosted look as the layer panels; dark mode's elevation overlay
          // would otherwise tint it differently.
          paper: { sx: (theme) => ({ ...frostedPaper(theme), backgroundImage: 'none' }) },
        }}
      >
        <Box
          sx={{
            width: { xs: 300, sm: 360 },
            p: 3,
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          {/* Header */}
          <Typography variant="h5" sx={{ fontWeight: 'bold' }}>
            spacelab/help
          </Typography>

          <Link
            href={`${DOCS_URL}using-the-app.html`}
            target="_blank"
            rel="noopener noreferrer"
            underline="none"
            color="inherit"
            variant="body2"
            sx={{ display: 'inline-flex', alignItems: 'center', alignSelf: 'flex-start', mt: 1 }}
          >
            Using the app guide
            <Icon icon="material-symbols-light:open-in-new" height={14} style={{ marginLeft: 4 }} />
          </Link>

          <Divider sx={{ my: 2 }} />

          {/* Content depends on whether a tissue has been selected */}
          {isTissueSelected ? (
            <TissueViewerHelp
              cellsAvailable={cellsAvailable}
              transcriptsAvailable={transcriptsAvailable}
              canConnectDataSource={canConnectDataSource}
            />
          ) : (
            <TissueGalleryHelp canConnectDataSource={canConnectDataSource} />
          )}

          {/* Support link */}
          <Divider sx={{ my: 2 }} />

          <Link
            href="https://explore.allenimmunology.org/contact"
            target="_blank"
            underline="none"
            color="inherit"
            sx={{ display: 'inline-flex', alignItems: 'center' }}
          >
            Support
            <Icon icon="material-symbols-light:open-in-new" height={14} style={{ marginLeft: 4 }} />
          </Link>
        </Box>
      </Drawer>
    </>
  );
}
