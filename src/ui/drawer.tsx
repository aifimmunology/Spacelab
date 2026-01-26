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
} from "@mui/material";
import { Icon } from "@iconify/react";
import { ICON_HEIGHT } from "../config/constants";

type LayerSectionProps = {
  icon: string;
  title: string;
  children: React.ReactNode;
};

function LayerSection({ icon, title, children }: LayerSectionProps) {
  return (
    <Stack spacing={0.5}>
      <Stack direction="row" spacing={1} alignItems="center">
        <Icon icon={icon} width={22} height={22} />
        <Typography variant="subtitle1" fontWeight="bold">
          {title}
        </Typography>
      </Stack>
      <Typography variant="body2">{children}</Typography>
    </Stack>
  );
}

export default function InfoDrawer() {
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
          <Typography variant="h5" fontWeight="bold">
            App Info
          </Typography>

          <Divider sx={{ my: 2 }} />

          <Typography variant="body2" color="text.secondary">
            Use the left sidebar to manipulate the data layers. The plot shows:
          </Typography>

          {/* Content */}
          <Stack spacing={2.5} sx={{ mt: 2, flexGrow: 1 }}>
            <LayerSection
              icon="material-symbols-light:image-outline"
              title="Tissue Image Layer"
            >
              The base layer consists of a multi-channel tissue image. Use the
              Tissue Image Layer controls to toggle channel visibility and set
              contrast limits.
            </LayerSection>

            <LayerSection
              icon="material-symbols-light:scatter-plot-outline"
              title="Cells Layer"
            >
              Algorithmically-determined polygons representing cell boundaries
              are overlaid on top of the tissue image layer. Use the cells layer
              controls to modify the polygons.
            </LayerSection>

            <LayerSection icon="ph:dna-light" title="Transcripts Layer">
              Transcripts are plotted on the top layer as individual points or as
              a density map. Use the transcript layer controls to modify the
              transcript display.
            </LayerSection>

            {/* Authors & Citation */}
            <Box>
              <Typography variant="subtitle1" fontWeight="bold" gutterBottom>
                Authors and citation
              </Typography>

              <Divider sx={{ mb: 1.5 }} />

              <Typography variant="subtitle2" fontWeight="bold">
                Citation
              </Typography>

              <Typography variant="body2" sx={{ mt: 0.5 }}>
                For full citation information related to this study, see the{" "}
                <Link
                  href="https://apps.allenimmunology.org/aifi/resources/imm-health-atlas/cite/"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Citation and Contributors
                </Link>{" "}
                page.
              </Typography>

              <Typography
                variant="subtitle2"
                fontWeight="bold"
                sx={{ mt: 2 }}
              >
                Visualization App Authors
              </Typography>

              <List dense disablePadding>
                <ListItem disableGutters>
                  <Typography variant="body2">
                    Christian M. La France&nbsp;
                    <Link
                      href="https://orcid.org/0009-0006-0763-2002"
                      target="_blank"
                      rel="noopener noreferrer"
                      sx={{
                        display: "inline-flex",
                        alignItems: "center",
                        ml: 0.5,
                      }}
                    >
                      <Icon icon="academicons:orcid" height={18} />
                    </Link>
                  </Typography>
                </ListItem>
              </List>
            </Box>
          </Stack>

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
