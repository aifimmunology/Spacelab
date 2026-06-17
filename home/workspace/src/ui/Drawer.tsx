import * as React from "react";
import {
  Drawer,
  IconButton,
  Box,
  Typography,
  Link,
  Divider,
  List,
  ListItem,
  Stack,
  Chip,
} from "@mui/material";
import { Icon } from "@iconify/react";
import { ICON_HEIGHT } from "../config/constants";
import { DatasetConfig } from "../config/types";


type LayerSectionProps = {
  icon: string;
  title: string;
  children: React.ReactNode;
};


function LayerSection({ icon, title, children }: LayerSectionProps) {
  return (
    <Stack spacing={0.5}>
      <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
        <Icon icon={icon} width={ICON_HEIGHT} height={ICON_HEIGHT} />
        <Typography variant="subtitle1" sx={{ fontWeight: "bold" }}>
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
}: {
  cellsAvailable: boolean;
  transcriptsAvailable: boolean;
}) {
  return (
    <>
      <Typography variant="body2" color="text.secondary">
        Use the icon buttons in the top header and left sidebar to control the viewer. Hover over each icon to see a message with its function.
      </Typography>

      <Stack spacing={2.5} sx={{ mt: 2, flexGrow: 1 }}>
        <LayerSection
          icon="material-symbols-light:keyboard-return-rounded"
          title="Return to Tissue Selection"
        >
          Return to the tissue selection screen to browse and load a different
          tissue.
        </LayerSection>

        <LayerSection
          icon="hugeicons:image-download-02"
          title="Download Image"
        >
          Download the current view as an image, including the color legends for
          the active layers.
        </LayerSection>

        <LayerSection
          icon="ph:share-network"
          title="Share View"
        >
          Copy a shareable link that reproduces the current view — the selected
          tissue, all layer settings, and the current zoom and position.
        </LayerSection>

        <LayerSection
          icon="material-symbols-light:image-outline"
          title="Tissue Image Layer"
        >
          The base layer consists of a multi-channel tissue image. Use the
          Tissue Image Layer controls to toggle channel visibility and set
          contrast limits.
        </LayerSection>

        {cellsAvailable && (
          <LayerSection
            icon="material-symbols-light:scatter-plot-outline"
            title="Cells Layer"
          >
            Algorithmically-determined polygons representing cell boundaries
            are overlaid on top of the tissue image layer. Use the cells layer
            controls to modify the polygons.
          </LayerSection>
        )}

        {transcriptsAvailable && (
          <LayerSection icon="ph:dna-light" title="Transcripts Layer">
            Transcripts are plotted on the top layer as individual points or as
            a density map. Use the transcript layer controls to modify the
            transcript display.
          </LayerSection>
        )}
      </Stack>
    </>
  );
}

function TissueGalleryHelp() {
  return (
    <>
      <Typography variant="body2" color="text.secondary">
        Browse the available tissues and select one to open the interactive
        viewer. From here you can:
      </Typography>

      <Stack spacing={2.5} sx={{ mt: 2, flexGrow: 1 }}>
        <LayerSection
          icon="material-symbols-light:filter-alt-outline"
          title="Filter Tissues"
        >
          Use the metadata chips to the left of the page to narrow the gallery.
          Click a chip to apply a filter and click it again to clear it.
        </LayerSection>

        <LayerSection
          icon="material-symbols-light:dashboard-outline"
          title="Tissue Cards"
        >
          Each card shows a thumbnail along with high-level metadata for a
          tissue. Scroll through the cards to explore the available datasets.
        </LayerSection>

        <LayerSection
          icon="material-symbols-light:open-in-new"
          title="Load a Tissue"
        >
          Click "Load Tissue" on a card to open it in the viewer, where you can
          explore the available data for the selected tissue.
        </LayerSection>
      </Stack>
    </>
  );
}

export default function InfoDrawer({
  datasetConfig,
  isTissueSelected,
  cellsAvailable,
  transcriptsAvailable,
}: {
  datasetConfig: DatasetConfig;
  isTissueSelected: boolean;
  cellsAvailable: boolean;
  transcriptsAvailable: boolean;
}) {
  const [open, setOpen] = React.useState(false);

  const toggleDrawer = (newOpen: boolean) => () => {
    setOpen(newOpen);
  };

  return (
    <>
      <IconButton sx={{ color: "white" }} onClick={toggleDrawer(true)}>
        <Icon icon="material-symbols-light:help-outline" height={ICON_HEIGHT} />
      </IconButton>

      <Drawer anchor="right" open={open} onClose={toggleDrawer(false)}>
        <Box
          sx={{
            width: { xs: 300, sm: 360 },
            p: 3,
            height: "100%",
            display: "flex",
            flexDirection: "column",
          }}
        >
          {/* Header */}
          <Typography variant="h5" sx={{ fontWeight: "bold" }}>
            spatial transcriptomics viewer/help
          </Typography>

          <Divider sx={{ my: 2 }} />

          {/* Content depends on whether a tissue has been selected */}
          {isTissueSelected ? (
            <TissueViewerHelp cellsAvailable={cellsAvailable} transcriptsAvailable={transcriptsAvailable} />
          ) : (
            <TissueGalleryHelp />
          )}

          {datasetConfig.authors && datasetConfig.authors.length > 0 && (
            <Box sx={{ mb: 1.5 }}>
              <Typography variant="caption" component="div" color="text.secondary" gutterBottom>
                Visualization App Contributors:
              </Typography>
              <Stack direction="row" spacing={1} sx={{ mt: 0.5, flexWrap: "wrap" }}>
                {datasetConfig.authors.map((author, i) => (
                  <Chip
                    key={i}
                    label={author.name}
                    component="a"
                    href={author.link}
                    target="_blank"
                    clickable
                    size="small"
                    variant="outlined"
                  />
                ))}
              </Stack>
            </Box>
          )}

          {/* Support link */}
          <Divider sx={{ my: 2 }} />

          <Link
            href="https://explore.allenimmunology.org/contact"
            target="_blank"
            underline="none"
            color="inherit"
            sx={{ display: "inline-flex", alignItems: "center" }}
          >
            Support
            <Icon
              icon="akar-icons:link-out"
              height={14}
              style={{ marginLeft: 4 }}
            />
          </Link>
        </Box>
      </Drawer>
    </>
  );
}
