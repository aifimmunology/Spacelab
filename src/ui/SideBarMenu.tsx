import React from 'react';
import { downloadHeatmapImage } from '../utils/heatmapExport';
import { Box, Typography, IconButton, Tooltip, Badge, Collapse, Slider } from '@mui/material';
import { Icon } from '@iconify/react';
import { UmapMenu } from './UmapMenu';
import type { GeneGroup } from '../utils/geneGroups';

import { APP_VERSION, HEADER_HEIGHT, ICON_HEIGHT, ICON_WIDTH } from '../config/constants';
import type { ActiveSelectionType } from '../config/types';
import { frostedPaper } from './frostedPanel';
import { EASE_SPRING, badgeBump, enter, popIn, riseIn, slideInLeft } from './motion';
import { type UmapColorOption, useIsMobile, useUmapStacked } from '../components/UmapPane';

// A hidden layer swaps its count bubble for an eye-off icon, so it reads as hidden from the rail.
const HIDDEN_BADGE = {
  '& .MuiBadge-badge': {
    backgroundColor: 'transparent',
    color: 'text.secondary',
    padding: 0,
    minWidth: 0,
    height: 'auto',
    lineHeight: 0,
  },
};

function LayerBadge({
  hidden,
  count,
  children,
}: {
  hidden: boolean;
  count: number;
  children: React.ReactNode;
}) {
  if (hidden) {
    return (
      <Badge
        badgeContent={<Icon icon={HIDE_LAYER_ICON} width={16} height={16} />}
        sx={HIDDEN_BADGE}
      >
        {children}
      </Badge>
    );
  }
  return (
    <Badge key={count} badgeContent={count} color="primary" sx={BUMP}>
      {children}
    </Badge>
  );
}

const BUMP = { '& .MuiBadge-badge:not(.MuiBadge-invisible)': enter(badgeBump, { duration: 420 }) };

// A hidden layer's controls stay on screen but out of the way: blurred, dimmed
// and not interactive, with the notice below on top.
const mutedSx = (muted: boolean) => ({
  transition: 'filter 250ms ease, opacity 250ms ease',
  ...(muted && {
    filter: 'blur(3px) grayscale(0.6)',
    opacity: 0.35,
    pointerEvents: 'none',
    userSelect: 'none',
  }),
});

const SHOW_LAYER_ICON = 'material-symbols-light:visibility-outline-rounded';
const HIDE_LAYER_ICON = 'material-symbols-light:visibility-off-outline-rounded';

function HiddenLayerNotice({ onUnhide }: { onUnhide: () => void }) {
  return (
    <Box
      role="status"
      sx={{
        position: 'absolute',
        inset: 0,
        zIndex: 1,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        p: 3,
        // The muted panel underneath blocks pointers, so clicks land here.
        pointerEvents: 'none',
      }}
    >
      <Box
        sx={{
          pointerEvents: 'auto',
          textAlign: 'center',
          px: 3,
          py: 2.5,
          borderRadius: 3,
          bgcolor: 'background.paper',
          border: 1,
          borderColor: 'divider',
          boxShadow: 6,
          ...enter(popIn, { duration: 340 }),
        }}
      >
        <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
          This layer is hidden
        </Typography>
        <Typography
          variant="body2"
          color="text.secondary"
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 0.5,
            mt: 0.5,
          }}
        >
          Use
          <Tooltip title="Show layer" arrow>
            <IconButton size="small" onClick={onUnhide} aria-label="Show layer" color="primary">
              <Icon icon={SHOW_LAYER_ICON} width={ICON_WIDTH} height={ICON_HEIGHT} />
            </IconButton>
          </Tooltip>
          to unhide
        </Typography>
      </Box>
    </Box>
  );
}

interface SideBarMenuProps {
  theme: any;
  sidebarVisible: boolean;
  activeSection: ActiveSelectionType;
  setActiveSection: React.Dispatch<React.SetStateAction<ActiveSelectionType>>;
  settingsOpen: boolean;
  setSettingsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  dataVisibility: Record<string, boolean>;
  handleDataVisibility: (key: string, checked: boolean) => void;

  cellsAvailable: boolean;
  transcriptsAvailable: boolean;
  transcriptSelectionCount: number;
  lassoHasSelection: boolean;
  cellsBadgeContent: number;
  tissueBadgeContent: number;

  // section content renderers
  renderDatasetInfo: () => React.ReactNode;
  renderTissueControls: () => React.ReactNode;
  renderCellsControls: () => React.ReactNode;
  renderCellsSettings: () => React.ReactNode;
  renderCellsHeatmap: () => React.ReactNode;
  heatmapOpen: boolean;
  setHeatmapOpen: (open: boolean) => void;
  renderTranscriptControls: () => React.ReactNode;
  renderTranscriptSettings: () => React.ReactNode;
  renderLassoSettings: () => React.ReactNode;
  renderLassoControls: () => React.ReactNode;
  // Expression gradients: off without a readable per-cell expression matrix (the reason says why).
  gradientUnavailableReason: string | null;
  gradientHasLine: boolean;
  renderGradientControls: () => React.ReactNode;
  renderGradientSettings: () => React.ReactNode;
  renderPresetsControls: () => React.ReactNode;
  presetCount: number;

  umapAvailable: boolean;
  umapSide: 'left' | 'right' | null;
  setUmapSide: (side: 'left' | 'right' | null) => void;
  umapPointSize: number;
  setUmapPointSize: (size: number) => void;
  umapColorOptions: UmapColorOption[];
  umapGeneMissing: boolean;
  // The manifest's gene groups, which the UMAP menu lists its genes under.
  umapGeneGroups: GeneGroup[];
  umapGroupOpen: Record<string, boolean>;
  setUmapGroupOpen: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
}

// Left-hand navigation: a vertical icon rail (always visible while a tissue is
// selected) plus the expandable panel that opens for the active section. Pure
// layout — all data and handlers are supplied by the parent.
export default function SideBarMenu({
  theme,
  sidebarVisible,
  activeSection,
  setActiveSection,
  settingsOpen,
  setSettingsOpen,
  dataVisibility,
  handleDataVisibility,
  cellsAvailable,
  transcriptsAvailable,
  transcriptSelectionCount,
  lassoHasSelection,
  cellsBadgeContent,
  tissueBadgeContent,
  renderDatasetInfo,
  renderTissueControls,
  renderCellsControls,
  renderCellsSettings,
  renderCellsHeatmap,
  heatmapOpen,
  setHeatmapOpen,
  renderTranscriptControls,
  renderTranscriptSettings,
  renderLassoSettings,
  renderLassoControls,
  gradientUnavailableReason,
  gradientHasLine,
  renderGradientControls,
  renderGradientSettings,
  renderPresetsControls,
  presetCount,
  umapAvailable,
  umapSide,
  setUmapSide,
  umapPointSize,
  setUmapPointSize,
  umapColorOptions,
  umapGeneMissing,
  umapGeneGroups,
  umapGroupOpen,
  setUmapGroupOpen,
}: SideBarMenuProps) {
  // The section whose content is currently displayed. It lags activeSection by
  // retaining the last non-null value so the panel keeps its content while it
  // slides closed (rather than going empty the instant activeSection clears).
  const umapStacked = useUmapStacked();
  const isMobile = useIsMobile();
  // Drawing a lasso needs a precise pointer; close it if the window shrinks to phone width.
  React.useEffect(() => {
    if (isMobile && (activeSection === 'lasso' || activeSection === 'gradient'))
      setActiveSection(null);
  }, [isMobile, activeSection, setActiveSection]);
  // Its genes come from the Transcripts layer, so it goes with it.
  const gradientAvailable = cellsAvailable && transcriptsAvailable && !gradientUnavailableReason;
  React.useEffect(() => {
    if (!gradientAvailable && activeSection === 'gradient') setActiveSection(null);
  }, [gradientAvailable, activeSection, setActiveSection]);
  React.useEffect(() => {
    if (!umapAvailable && activeSection === 'umap') setActiveSection(null);
  }, [umapAvailable, activeSection, setActiveSection]);
  const railRef = React.useRef<HTMLDivElement>(null);
  const [indicator, setIndicator] = React.useState({ top: 0, height: 48, shown: false });
  React.useLayoutEffect(() => {
    const btn = activeSection
      ? railRef.current?.querySelector<HTMLElement>(`[data-section="${activeSection}"]`)
      : null;
    // Closing keeps the last position so the bar shrinks in place.
    setIndicator((prev) =>
      btn
        ? { top: btn.offsetTop, height: btn.offsetHeight, shown: true }
        : { ...prev, shown: false },
    );
  }, [activeSection]);
  const [displaySection, setDisplaySection] = React.useState<ActiveSelectionType>(activeSection);
  React.useEffect(() => {
    if (activeSection) setDisplaySection(activeSection);
  }, [activeSection]);

  // Same idea for the settings panel: keep rendering the last section's settings
  // while it collapses.
  const settingsVisible =
    settingsOpen &&
    (activeSection === 'cells' ||
      activeSection === 'transcripts' ||
      activeSection === 'lasso' ||
      activeSection === 'gradient' ||
      activeSection === 'umap');

  const heatmapVisible = heatmapOpen && activeSection === 'cells';
  // Built only while the pane is open; the last one is kept so it doesn't empty out as it
  // slides closed.
  const heatmapContent = React.useRef<React.ReactNode>(null);
  if (heatmapVisible) heatmapContent.current = renderCellsHeatmap();

  // The data layers can be switched off (the toggle in the panel header); say so in
  // the title, since the panel's own controls still work on a hidden layer.
  const layerHidden =
    (displaySection === 'tissue' ||
      displaySection === 'cells' ||
      displaySection === 'transcripts') &&
    !dataVisibility[displaySection];

  return (
    <>
      {/* ICON RAIL */}
      <Box
        ref={railRef}
        sx={{
          position: 'absolute',
          top: 0,
          left: 0,
          zIndex: 1000,
          width: HEADER_HEIGHT,
          // Fills the viewer, which is already the window minus the header.
          height: '100%',
          backgroundColor: theme.palette.background.paper,
          borderRight: `1px solid ${theme.palette.divider}`,
          boxShadow: 3,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          py: 0,
          gap: 0,
        }}
      >
        {/* One indicator that glides between sections instead of each button
            drawing its own border. */}
        <Box
          aria-hidden
          sx={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: 3,
            height: indicator.height,
            zIndex: 1,
            pointerEvents: 'none',
            bgcolor: 'primary.main',
            borderRadius: '0 3px 3px 0',
            boxShadow: `0 0 8px ${theme.palette.primary.main}`,
            transform: `translateY(${indicator.top}px) scaleY(${indicator.shown ? 1 : 0})`,
            transition: `transform 420ms ${EASE_SPRING}`,
          }}
        />
        <Tooltip title="Data info" placement="right" arrow>
          <IconButton
            onClick={() =>
              setActiveSection(activeSection === 'dataset-info' ? null : 'dataset-info')
            }
            aria-label="Data info"
            aria-pressed={activeSection === 'dataset-info'}
            data-section="dataset-info"
            sx={{
              width: HEADER_HEIGHT,
              height: 48,
              borderRadius: 0,
              color: theme.palette.text.primary,
              borderLeft: '3px solid transparent',
              backgroundColor:
                activeSection === 'dataset-info' ? theme.palette.action.selected : 'transparent',
              '&:hover': {
                backgroundColor: theme.palette.action.hover,
              },
            }}
          >
            <Icon
              icon="material-symbols-light:info-outline"
              width={ICON_WIDTH}
              height={ICON_HEIGHT}
            />
          </IconButton>
        </Tooltip>

        <Box
          sx={{
            width: HEADER_HEIGHT * 0.5,
            mx: `${HEADER_HEIGHT * 0.25}px`,
            borderBottom: `1px solid ${theme.palette.divider}`,
          }}
        >
          {' '}
        </Box>

        <Tooltip title="Tissue image layer" placement="right" arrow>
          <IconButton
            onClick={() => setActiveSection(activeSection === 'tissue' ? null : 'tissue')}
            aria-label="Tissue image layer"
            aria-pressed={activeSection === 'tissue'}
            data-section="tissue"
            sx={{
              width: HEADER_HEIGHT,
              height: 48,
              borderRadius: 0,
              color: theme.palette.text.primary,
              borderLeft: '3px solid transparent',
              backgroundColor:
                activeSection === 'tissue' ? theme.palette.action.selected : 'transparent',
              '&:hover': {
                backgroundColor: theme.palette.action.hover,
              },
            }}
          >
            <LayerBadge hidden={!dataVisibility.tissue} count={tissueBadgeContent}>
              <Icon
                icon="material-symbols-light:image-outline"
                width={ICON_WIDTH}
                height={ICON_HEIGHT}
              />
            </LayerBadge>
          </IconButton>
        </Tooltip>

        <Tooltip
          title={
            cellsAvailable
              ? 'Cells layer'
              : 'Cell segmentations are not available for this data set'
          }
          placement="right"
          arrow
        >
          {/* span wrapper so the tooltip still shows when the button is disabled */}
          <span>
            <IconButton
              disabled={!cellsAvailable}
              onClick={() => setActiveSection(activeSection === 'cells' ? null : 'cells')}
              aria-label="Cells layer"
              aria-pressed={activeSection === 'cells'}
              data-section="cells"
              sx={{
                width: HEADER_HEIGHT,
                height: 48,
                borderRadius: 0,
                color: theme.palette.text.primary,
                borderLeft: '3px solid transparent',
                backgroundColor:
                  activeSection === 'cells' ? theme.palette.action.selected : 'transparent',
                '&.Mui-disabled': {
                  color: theme.palette.action.disabled,
                },
                '&:hover': {
                  backgroundColor: theme.palette.action.hover,
                },
              }}
            >
              <LayerBadge
                hidden={cellsAvailable && !dataVisibility.cells}
                count={cellsAvailable ? cellsBadgeContent : 0}
              >
                <Icon
                  icon="material-symbols-light:scatter-plot-outline"
                  width={ICON_WIDTH}
                  height={ICON_HEIGHT}
                />
              </LayerBadge>
            </IconButton>
          </span>
        </Tooltip>

        <Tooltip
          title={
            transcriptsAvailable
              ? 'Transcripts layer'
              : 'Transcriptomic data are not available for this data set'
          }
          placement="right"
          arrow
        >
          {/* span wrapper so the tooltip still shows when the button is disabled */}
          <span>
            <IconButton
              disabled={!transcriptsAvailable}
              onClick={() =>
                setActiveSection(activeSection === 'transcripts' ? null : 'transcripts')
              }
              aria-label="Transcripts layer"
              aria-pressed={activeSection === 'transcripts'}
              data-section="transcripts"
              sx={{
                width: HEADER_HEIGHT,
                height: 48,
                borderRadius: 0,
                color: theme.palette.text.primary,
                borderLeft: '3px solid transparent',
                backgroundColor:
                  activeSection === 'transcripts' ? theme.palette.action.selected : 'transparent',
                '&.Mui-disabled': {
                  color: theme.palette.action.disabled,
                },
                '&:hover': {
                  backgroundColor: theme.palette.action.hover,
                },
              }}
            >
              <LayerBadge
                hidden={transcriptsAvailable && !dataVisibility.transcripts}
                count={transcriptsAvailable ? transcriptSelectionCount : 0}
              >
                <Icon
                  icon="material-symbols-light:genetics"
                  width={ICON_WIDTH}
                  height={ICON_HEIGHT}
                />
              </LayerBadge>
            </IconButton>
          </span>
        </Tooltip>

        <Tooltip
          title={umapAvailable ? 'UMAP plot' : 'No UMAP coordinates found'}
          placement="right"
          arrow
        >
          {/* span wrapper so the tooltip still shows when the button is disabled */}
          <span>
            <IconButton
              disabled={!umapAvailable}
              onClick={() => setActiveSection(activeSection === 'umap' ? null : 'umap')}
              aria-label="UMAP plot"
              aria-pressed={activeSection === 'umap'}
              data-section="umap"
              sx={{
                width: HEADER_HEIGHT,
                height: 48,
                borderRadius: 0,
                color: theme.palette.text.primary,
                borderLeft: '3px solid transparent',
                backgroundColor:
                  activeSection === 'umap' ? theme.palette.action.selected : 'transparent',
                '&.Mui-disabled': {
                  color: theme.palette.action.disabled,
                },
                '&:hover': {
                  backgroundColor: theme.palette.action.hover,
                },
              }}
            >
              <Badge variant="dot" invisible={!umapSide} color="primary">
                <Icon
                  icon="material-symbols-light:bubble-chart-outline"
                  width={ICON_WIDTH}
                  height={ICON_HEIGHT}
                />
              </Badge>
            </IconButton>
          </span>
        </Tooltip>

        <Box
          sx={{
            width: HEADER_HEIGHT * 0.5,
            mx: `${HEADER_HEIGHT * 0.25}px`,
            borderBottom: `1px solid ${theme.palette.divider}`,
          }}
        >
          {' '}
        </Box>

        <Tooltip
          title={
            isMobile
              ? 'The lasso tool is disabled on mobile'
              : cellsAvailable
                ? 'Lasso select'
                : 'Cell segmentations are not available for this data set'
          }
          placement="right"
          arrow
        >
          {/* span wrapper so the tooltip still shows when the button is disabled */}
          <span>
            <IconButton
              disabled={!cellsAvailable || isMobile}
              onClick={() => setActiveSection(activeSection === 'lasso' ? null : 'lasso')}
              aria-label="Lasso select"
              aria-pressed={activeSection === 'lasso'}
              data-section="lasso"
              sx={{
                width: HEADER_HEIGHT,
                height: 48,
                borderRadius: 0,
                color: theme.palette.text.primary,
                borderLeft: '3px solid transparent',
                backgroundColor:
                  activeSection === 'lasso' ? theme.palette.action.selected : 'transparent',
                '&.Mui-disabled': {
                  color: theme.palette.action.disabled,
                },
                '&:hover': {
                  backgroundColor: theme.palette.action.hover,
                },
              }}
            >
              <Badge variant="dot" invisible={!lassoHasSelection} color="primary">
                <Icon
                  icon="material-symbols-light:lasso-select-rounded"
                  width={ICON_WIDTH}
                  height={ICON_HEIGHT}
                />
              </Badge>
            </IconButton>
          </span>
        </Tooltip>

        <Tooltip
          title={
            isMobile
              ? 'Expression gradients are disabled on mobile'
              : !cellsAvailable
                ? 'Cell segmentations are not available for this data set'
                : !transcriptsAvailable
                  ? 'Transcriptomic data are not available for this data set'
                  : (gradientUnavailableReason ?? 'Expression gradient')
          }
          placement="right"
          arrow
        >
          {/* span wrapper so the tooltip still shows when the button is disabled */}
          <span>
            <IconButton
              disabled={!gradientAvailable || isMobile}
              onClick={() => setActiveSection(activeSection === 'gradient' ? null : 'gradient')}
              aria-label="Expression gradient"
              aria-pressed={activeSection === 'gradient'}
              data-section="gradient"
              sx={{
                width: HEADER_HEIGHT,
                height: 48,
                borderRadius: 0,
                color: theme.palette.text.primary,
                borderLeft: '3px solid transparent',
                backgroundColor:
                  activeSection === 'gradient' ? theme.palette.action.selected : 'transparent',
                '&.Mui-disabled': {
                  color: theme.palette.action.disabled,
                },
                '&:hover': {
                  backgroundColor: theme.palette.action.hover,
                },
              }}
            >
              <Badge variant="dot" invisible={!gradientHasLine} color="primary">
                <Icon
                  icon="material-symbols-light:edit-line-outline-rounded"
                  width={ICON_WIDTH}
                  height={ICON_HEIGHT}
                />
              </Badge>
            </IconButton>
          </span>
        </Tooltip>

        <Tooltip title="Presets" placement="right" arrow>
          <IconButton
            onClick={() => setActiveSection(activeSection === 'presets' ? null : 'presets')}
            aria-label="Presets"
            aria-pressed={activeSection === 'presets'}
            data-section="presets"
            sx={{
              width: HEADER_HEIGHT,
              height: 48,
              borderRadius: 0,
              color: theme.palette.text.primary,
              borderLeft: '3px solid transparent',
              backgroundColor:
                activeSection === 'presets' ? theme.palette.action.selected : 'transparent',
              '&:hover': {
                backgroundColor: theme.palette.action.hover,
              },
            }}
          >
            <Badge badgeContent={presetCount} color="primary" max={99}>
              <Icon
                icon="material-symbols-light:library-add-outline-rounded"
                width={ICON_WIDTH}
                height={ICON_HEIGHT}
              />
            </Badge>
          </IconButton>
        </Tooltip>

        <Box sx={{ flexGrow: 1 }} />

        <Typography
          variant="caption"
          sx={{
            p: 1,
            opacity: 0.5,
            borderTop: `1px solid ${theme.palette.divider}`,
            textAlign: 'center',
          }}
        >
          v{APP_VERSION}
        </Typography>
      </Box>

      {sidebarVisible && (
        <Box
          sx={{
            position: 'absolute',
            top: 0,
            left: HEADER_HEIGHT,
            zIndex: 999,
            // The positioned parent is already sized below the header, so fill
            // it; a viewport-based height overshoots the window by the header's
            // height and clips the bottom of every panel.
            height: '100%',
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'stretch',
          }}
        >
          {/* MAIN PANEL */}
          <Collapse
            orientation="horizontal"
            in={!!activeSection}
            timeout={{ enter: 300, exit: 180 }}
            unmountOnExit
            sx={{ height: '100%' }}
          >
            <Box
              sx={{
                ...frostedPaper(theme),
                borderRadius: 0,
                borderRight: `1px solid ${theme.palette.divider}`,
                boxShadow: 3,
                // On phones the panel becomes a near-full-width drawer (leaving the
                // icon rail visible); on tablet/desktop it keeps its fixed sizing.
                width: { xs: `calc(100vw - ${HEADER_HEIGHT}px)`, sm: '30.8vw' },
                minWidth: { xs: 0, sm: '330px' },
                maxWidth: { xs: 'none', sm: '440px' },
                height: '100%',
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
              }}
            >
              <Box
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  p: 2,
                }}
              >
                <Box sx={{ display: 'flex', alignItems: 'center' }}>
                  <Typography
                    variant="h6"
                    key={displaySection}
                    sx={enter(slideInLeft, { duration: 360 })}
                  >
                    {displaySection === 'dataset-info' && 'Data info'}
                    {displaySection === 'tissue' && 'Tissue Image Layer'}
                    {displaySection === 'cells' && 'Cells Layer'}
                    {displaySection === 'transcripts' && 'Transcripts Layer'}
                    {displaySection === 'lasso' && 'Lasso Select'}
                    {displaySection === 'gradient' && 'Expression Gradient'}
                    {displaySection === 'presets' && 'Presets'}
                    {displaySection === 'umap' && 'UMAP Plot'}
                    {layerHidden && (
                      <>
                        {' '}
                        <Box
                          component="span"
                          sx={{ fontSize: '0.75em', fontWeight: 400, color: 'text.secondary' }}
                        >
                          (hidden)
                        </Box>
                      </>
                    )}
                  </Typography>
                </Box>

                <Box sx={{ display: 'flex', alignItems: 'center' }}>
                  {(displaySection === 'cells' ||
                    displaySection === 'transcripts' ||
                    displaySection === 'lasso' ||
                    displaySection === 'gradient' ||
                    displaySection === 'umap') && (
                    <Tooltip title="Settings" placement="bottom" arrow>
                      <IconButton
                        onClick={() => setSettingsOpen((prev) => !prev)}
                        size="small"
                        aria-label="Settings"
                        aria-pressed={settingsOpen}
                        sx={{
                          color: settingsOpen
                            ? theme.palette.primary.main
                            : theme.palette.text.secondary,
                        }}
                      >
                        <Icon
                          icon="material-symbols-light:settings-outline"
                          width={ICON_WIDTH}
                          height={ICON_HEIGHT}
                        />
                      </IconButton>
                    </Tooltip>
                  )}

                  {displaySection &&
                    displaySection !== 'dataset-info' &&
                    displaySection !== 'lasso' &&
                    displaySection !== 'gradient' &&
                    displaySection !== 'presets' &&
                    displaySection !== 'umap' && (
                      <Tooltip
                        title={dataVisibility[displaySection] ? 'Hide layer' : 'Show layer'}
                        placement="bottom"
                        arrow
                      >
                        <IconButton
                          onClick={() =>
                            handleDataVisibility(displaySection, !dataVisibility[displaySection])
                          }
                          size="small"
                          aria-label={dataVisibility[displaySection] ? 'Hide layer' : 'Show layer'}
                          sx={{ color: theme.palette.text.secondary }}
                        >
                          <Icon
                            icon={
                              dataVisibility[displaySection] ? HIDE_LAYER_ICON : SHOW_LAYER_ICON
                            }
                            width={ICON_WIDTH}
                            height={ICON_HEIGHT}
                          />
                        </IconButton>
                      </Tooltip>
                    )}

                  <Tooltip title="Hide sidebar" placement="bottom" arrow>
                    <IconButton
                      onClick={() => setActiveSection(null)}
                      size="small"
                      aria-label="Hide sidebar"
                      sx={{ color: theme.palette.text.secondary }}
                    >
                      <Icon
                        icon="material-symbols-light:left-panel-close-outline-rounded"
                        width={ICON_WIDTH}
                        height={ICON_HEIGHT}
                      />
                    </IconButton>
                  </Tooltip>
                </Box>
              </Box>

              <Box
                sx={{
                  position: 'relative',
                  flex: 1,
                  minHeight: 0,
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                <Box
                  key={displaySection}
                  inert={layerHidden}
                  sx={{
                    flex: 1,
                    overflow: 'hidden',
                    display: 'flex',
                    flexDirection: 'column',
                    p: 1,
                    ...enter(riseIn, { duration: 380, delay: 40 }),
                    ...mutedSx(layerHidden),
                  }}
                >
                  {displaySection === 'dataset-info' && (
                    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
                      <Box sx={{ flexGrow: 1, overflowY: 'auto', px: 1 }}>
                        {renderDatasetInfo()}
                      </Box>
                    </Box>
                  )}

                  {displaySection === 'tissue' && renderTissueControls()}

                  {displaySection === 'cells' && (
                    <Box
                      sx={{
                        overflowY: 'auto',
                        flex: 1,
                        minHeight: 0,
                        display: 'flex',
                        flexDirection: 'column',
                      }}
                    >
                      {renderCellsControls()}
                    </Box>
                  )}

                  {displaySection === 'transcripts' && (
                    // The menu scrolls its own gene list, below controls that stay in view.
                    <Box
                      sx={{
                        flex: 1,
                        minHeight: 0,
                        display: 'flex',
                        flexDirection: 'column',
                        m: -1,
                      }}
                    >
                      {renderTranscriptControls()}
                    </Box>
                  )}

                  {displaySection === 'lasso' && (
                    // Like transcripts: controls stay in view over a scrolling chart.
                    <Box
                      sx={{
                        flex: 1,
                        minHeight: 0,
                        display: 'flex',
                        flexDirection: 'column',
                        m: -1,
                      }}
                    >
                      {renderLassoControls()}
                    </Box>
                  )}

                  {displaySection === 'gradient' && (
                    // Like the lasso: controls stay in view over a scrolling gene list.
                    <Box
                      sx={{
                        flex: 1,
                        minHeight: 0,
                        display: 'flex',
                        flexDirection: 'column',
                        m: -1,
                      }}
                    >
                      {renderGradientControls()}
                    </Box>
                  )}

                  {displaySection === 'presets' && (
                    // Like transcripts: the save form stays in view over a scrolling list.
                    <Box
                      sx={{
                        flex: 1,
                        minHeight: 0,
                        display: 'flex',
                        flexDirection: 'column',
                        m: -1,
                      }}
                    >
                      {renderPresetsControls()}
                    </Box>
                  )}

                  {displaySection === 'umap' && (
                    <Box
                      sx={{
                        flex: 1,
                        minHeight: 0,
                        display: 'flex',
                        flexDirection: 'column',
                        m: -1,
                      }}
                    >
                      <UmapMenu
                        side={umapSide}
                        setSide={setUmapSide}
                        stacked={umapStacked}
                        options={umapColorOptions}
                        geneGroups={umapGeneGroups}
                        groupOpen={umapGroupOpen}
                        setGroupOpen={setUmapGroupOpen}
                        geneMissing={umapGeneMissing}
                      />
                    </Box>
                  )}
                </Box>
                {layerHidden && displaySection && (
                  <HiddenLayerNotice onUnhide={() => handleDataVisibility(displaySection, true)} />
                )}
              </Box>
            </Box>
          </Collapse>
          {/* END MAIN PANEL */}

          {/* SETTINGS PANEL — stacks horizontally beside the main panel */}
          {/* On phones the settings panel overlays the main panel (absolute) so the
              two don't add up past the viewport width; on sm+ it stacks beside it. */}
          <Collapse
            orientation="horizontal"
            in={settingsVisible}
            timeout={{ enter: 260, exit: 180 }}
            unmountOnExit
            sx={{
              height: '100%',
              position: { xs: 'absolute', sm: 'static' },
              top: 0,
              left: 0,
              zIndex: 2,
            }}
          >
            <Box
              sx={{
                ...frostedPaper(theme),
                // Outline the outer (right) edge; the seam against the main panel
                // is already drawn by that panel's borderRight.
                borderRight: `1px solid ${theme.palette.divider}`,
                boxShadow: 3,
                width: { xs: `calc(100vw - ${HEADER_HEIGHT}px)`, sm: '24vw' },
                minWidth: { xs: 0, sm: '280px' },
                maxWidth: { xs: 'none', sm: '360px' },
                height: '100%',
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
              }}
            >
              <Box
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  p: 2,
                }}
              >
                <Typography variant="h6">Settings</Typography>
                <Tooltip title="Close settings" placement="bottom" arrow>
                  <IconButton
                    onClick={() => setSettingsOpen(false)}
                    size="small"
                    aria-label="Close settings"
                  >
                    <Icon
                      icon="material-symbols-light:close"
                      width={ICON_WIDTH}
                      height={ICON_HEIGHT}
                    />
                  </IconButton>
                </Tooltip>
              </Box>

              <Box
                key={displaySection}
                inert={layerHidden}
                sx={{
                  flex: 1,
                  overflowY: 'auto',
                  p: 1,
                  ...enter(riseIn, { duration: 380 }),
                  ...mutedSx(layerHidden),
                }}
              >
                {displaySection === 'cells' && renderCellsSettings()}

                {displaySection === 'transcripts' && renderTranscriptSettings()}

                {displaySection === 'lasso' && renderLassoSettings()}

                {displaySection === 'gradient' && renderGradientSettings()}

                {displaySection === 'umap' && (
                  <Box sx={{ display: 'flex', alignItems: 'center', px: 1, pt: 4 }}>
                    <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Point size</Typography>
                    <Slider
                      value={umapPointSize}
                      onChange={(_, value) => setUmapPointSize(value as number)}
                      aria-label="UMAP point size"
                      valueLabelDisplay="auto"
                      step={0.01}
                      min={0.01}
                      max={3}
                      sx={{ flexGrow: 1 }}
                    />
                  </Box>
                )}
              </Box>
            </Box>
          </Collapse>

          {/* HEATMAP PANEL — as wide as its plot needs */}
          <Collapse
            orientation="horizontal"
            in={heatmapVisible}
            timeout={{ enter: 260, exit: 180 }}
            unmountOnExit
            sx={{
              height: '100%',
              position: { xs: 'absolute', sm: 'static' },
              top: 0,
              left: 0,
              zIndex: 3,
            }}
          >
            <Box
              sx={{
                ...frostedPaper(theme),
                borderRight: `1px solid ${theme.palette.divider}`,
                boxShadow: 3,
                // Sized to the plot: only as wide as its SVG needs, capped so it scrolls.
                width: { xs: `calc(100vw - ${HEADER_HEIGHT}px)`, sm: 'max-content' },
                minWidth: { xs: 0, sm: '300px' },
                maxWidth: { xs: 'none', sm: '60vw' },
                height: '100%',
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
              }}
            >
              <Box
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  p: 2,
                }}
              >
                <Typography variant="h6">Annotation heatmap</Typography>
                <Box sx={{ display: 'flex', alignItems: 'center' }}>
                  <Tooltip title="Download heatmap image" placement="bottom" arrow>
                    <IconButton
                      onClick={() => void downloadHeatmapImage()}
                      size="small"
                      aria-label="Download heatmap image"
                    >
                      <Icon
                        icon="material-symbols-light:photo-camera-outline"
                        width={ICON_WIDTH}
                        height={ICON_HEIGHT}
                      />
                    </IconButton>
                  </Tooltip>
                  <Tooltip title="Close heatmap" placement="bottom" arrow>
                    <IconButton
                      onClick={() => setHeatmapOpen(false)}
                      size="small"
                      aria-label="Close heatmap"
                    >
                      <Icon
                        icon="material-symbols-light:close"
                        width={ICON_WIDTH}
                        height={ICON_HEIGHT}
                      />
                    </IconButton>
                  </Tooltip>
                </Box>
              </Box>
              <Box sx={{ flex: 1, overflow: 'auto', p: 1 }}>{heatmapContent.current}</Box>
            </Box>
          </Collapse>
        </Box>
      )}
    </>
  );
}
