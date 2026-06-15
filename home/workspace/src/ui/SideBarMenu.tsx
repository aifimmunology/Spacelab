import React from 'react';
import {
  Box, Typography, IconButton, Tooltip, Badge
} from '@mui/material';
import { Icon } from '@iconify/react';

import { APP_VERSION, HEADER_HEIGHT, ICON_HEIGHT, ICON_WIDTH } from '../config/constants';
import type { ActiveSelectionType } from '../config/types';

interface SideBarMenuProps {
  theme: any;
  sidebarVisible: boolean;
  activeSection: ActiveSelectionType;
  setActiveSection: React.Dispatch<React.SetStateAction<ActiveSelectionType>>;
  settingsOpen: boolean;
  setSettingsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  dataVisibility: Record<string, boolean>;
  handleDataVisibility: (key: string, checked: boolean) => void;

  transcriptsAvailable: boolean;
  transcriptSelectionCount: number;
  cellsBadgeContent: number;

  onReturnToSelection: () => void;
  onDownloadImage: () => void;

  // section content renderers
  renderDatasetInfo: () => React.ReactNode;
  renderTissueControls: () => React.ReactNode;
  renderCellsControls: () => React.ReactNode;
  renderCellsSettings: () => React.ReactNode;
  renderTranscriptControls: () => React.ReactNode;
  renderTranscriptSettings: () => React.ReactNode;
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
  transcriptsAvailable,
  transcriptSelectionCount,
  cellsBadgeContent,
  onReturnToSelection,
  onDownloadImage,
  renderDatasetInfo,
  renderTissueControls,
  renderCellsControls,
  renderCellsSettings,
  renderTranscriptControls,
  renderTranscriptSettings,
}: SideBarMenuProps) {

  return (
    <>
      {/* ICON RAIL */}
      <Box sx={{
        position: 'absolute',
        top: 0,
        left: 0,
        zIndex: 1000,
        width: HEADER_HEIGHT,
        height: 'calc(100vh - 32px)',
        backgroundColor: theme.palette.background.paper,
        borderRight: `1px solid ${theme.palette.divider}`,
        boxShadow: 3,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        py: 0,
        gap: 0,
      }}>

        <Tooltip title="Return to tissue selection screen" placement="right" arrow>
          <IconButton
            onClick={onReturnToSelection}
            sx={{
              width: HEADER_HEIGHT,
              height: 48,
              borderRadius: 0,
              backgroundColor: "transparent",
              color: theme.palette.text.primary,
              '&:hover': {
                backgroundColor: theme.palette.action.hover,
                color: theme.palette.text.primary,
              },
            }}
          >
            <Icon icon="material-symbols-light:keyboard-return-rounded" width={ICON_WIDTH} height={ICON_HEIGHT} />
          </IconButton>
        </Tooltip>

        <Tooltip title="Data info" placement="right" arrow>
          <IconButton
            onClick={() => setActiveSection(activeSection === 'dataset-info' ? null : 'dataset-info')}
            sx={{
              width: HEADER_HEIGHT,
              height: 48,
              borderRadius: 0,
              backgroundColor: activeSection === 'dataset-info' ? theme.palette.primary.main : 'transparent',
              color: activeSection === 'dataset-info' ? theme.palette.primary.contrastText : theme.palette.text.primary,
              '&:hover': {
                backgroundColor: activeSection === 'dataset-info' ? theme.palette.primary.dark : theme.palette.action.hover,
              },
            }}
          >
            <Icon icon="material-symbols-light:info-outline" width={ICON_WIDTH} height={ICON_HEIGHT} />
          </IconButton>
        </Tooltip>

        <Box sx={{ width: HEADER_HEIGHT, borderBottom: `1px solid ${theme.palette.divider}` }}> </Box>

        <Tooltip title="Tissue image layer" placement="right" arrow>
          <IconButton
            onClick={() => setActiveSection(activeSection === 'tissue' ? null : 'tissue')}
            sx={{
              width: HEADER_HEIGHT,
              height: 48,
              borderRadius: 0,
              backgroundColor: activeSection === 'tissue' ? theme.palette.primary.main : 'transparent',
              color: activeSection === 'tissue' ? theme.palette.primary.contrastText : theme.palette.text.primary,
              '&:hover': {
                backgroundColor: activeSection === 'tissue' ? theme.palette.primary.dark : theme.palette.action.hover,
              },
            }}
          >
            <Icon icon="hugeicons:image-02" width={ICON_WIDTH} height={ICON_HEIGHT} />
          </IconButton>
        </Tooltip>

        <Tooltip title="Cells layer" placement="right" arrow>
          <IconButton
            onClick={() => setActiveSection(activeSection === 'cells' ? null : 'cells')}
            sx={{
              width: HEADER_HEIGHT,
              height: 48,
              borderRadius: 0,
              backgroundColor: activeSection === 'cells' ? theme.palette.primary.main : 'transparent',
              color: activeSection === 'cells' ? theme.palette.primary.contrastText : theme.palette.text.primary,
              '&:hover': {
                backgroundColor: activeSection === 'cells' ? theme.palette.primary.dark : theme.palette.action.hover,
              },
            }}
          >
            <Badge badgeContent={cellsBadgeContent} color="primary">
              <Icon icon="material-symbols-light:scatter-plot-outline" width={ICON_WIDTH} height={ICON_HEIGHT} />
            </Badge>
          </IconButton>
        </Tooltip>

        {transcriptsAvailable && (
          <Tooltip title="Transcripts layer" placement="right" arrow>
            <IconButton
              onClick={() => setActiveSection(activeSection === 'transcripts' ? null : 'transcripts')}
              sx={{
                width: HEADER_HEIGHT,
                height: 48,
                borderRadius: 0,
                backgroundColor: activeSection === 'transcripts' ? theme.palette.primary.main : 'transparent',
                color: activeSection === 'transcripts' ? theme.palette.primary.contrastText : theme.palette.text.primary,
                '&:hover': {
                  backgroundColor: activeSection === 'transcripts' ? theme.palette.primary.dark : theme.palette.action.hover,
                },
              }}
            >
              <Badge badgeContent={transcriptSelectionCount} color="primary">
                <Icon icon="ph:dna-light" width={ICON_WIDTH} height={ICON_HEIGHT} />
              </Badge>
            </IconButton>
          </Tooltip>
        )}

        <Box sx={{ flexGrow: 1 }} />

        <Tooltip title="Download current view as image with legends" placement="right" arrow>
          <IconButton
            onClick={onDownloadImage}
            sx={{
              width: HEADER_HEIGHT,
              height: 48,
              borderRadius: 0,
            }}
          >
            <Icon icon="hugeicons:image-download-02" width={ICON_WIDTH} height={ICON_HEIGHT} />
          </IconButton>
        </Tooltip>

        <Typography
          variant="caption"
          sx={{
            p: 1,
            opacity: 0.5,
            borderTop: `1px solid ${theme.palette.divider}`,
            textAlign: 'center',
            mb: 3
          }}
        >
          v{APP_VERSION}
        </Typography>
      </Box>


      {sidebarVisible && activeSection && (
        <Box sx={{
          position: 'absolute',
          top: 0,
          left: HEADER_HEIGHT,
          zIndex: 999,
          height: '100vh',
          maxHeight: 'calc(100vh - 32px)',
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'stretch',
        }}>

          {/* MAIN PANEL */}
          <Box sx={{
            backgroundColor: theme.palette.background.paper,
            borderRadius: 0,
            boxShadow: 3,
            width: '28vw',
            minWidth: '300px',
            maxWidth: '400px',
            height: '100%',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
          }}>

          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              p: 2,
            }}
          >
            <Box sx={{ display: 'flex', alignItems: 'center' }}>
              <Typography variant="h6">
                {activeSection === 'dataset-info' && 'Data info'}
                {activeSection === 'tissue' && 'Tissue Image Layer'}
                {activeSection === 'cells' && 'Cells Layer'}
                {activeSection === 'transcripts' && 'Transcripts Layer'}
              </Typography>
            </Box>

            <Box sx={{ display: 'flex', alignItems: 'center' }}>
              {(activeSection === 'cells' || activeSection === 'transcripts') && (
                <Tooltip title="Settings" placement="bottom" arrow>
                  <IconButton
                    onClick={() => setSettingsOpen(prev => !prev)}
                    size="small"
                    sx={{
                      color: settingsOpen ? theme.palette.primary.main : theme.palette.text.primary,
                    }}
                  >
                    <Icon icon="material-symbols-light:settings-outline" width={ICON_WIDTH} height={ICON_HEIGHT} />
                  </IconButton>
                </Tooltip>
              )}

              {activeSection && activeSection !== "dataset-info" && (
                <Tooltip title={dataVisibility[activeSection] ? "Hide layer" : "Show layer"} placement="bottom" arrow>
                  <IconButton
                    onClick={() => handleDataVisibility(activeSection, !dataVisibility[activeSection])}
                    size="small"
                  >
                    <Icon
                      icon={dataVisibility[activeSection] ? "material-symbols-light:visibility-outline" : "material-symbols-light:visibility-off-outline"}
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
                >
                  <Icon icon="material-symbols-light:close" width={ICON_WIDTH} height={ICON_HEIGHT} />
                </IconButton>
              </Tooltip>
            </Box>
          </Box>

          <Box sx={{
            flex: 1,
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            p: 1,
          }}>

            {activeSection === 'dataset-info' && (
              <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
                <Box sx={{ flexGrow: 1, overflowY: 'auto', px: 1 }}>
                  {renderDatasetInfo()}
                </Box>
              </Box>
            )}

            {activeSection === 'tissue' && renderTissueControls()}

            {activeSection === 'cells' && (
              <Box sx={{ overflowY: 'auto', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                {renderCellsControls()}
              </Box>
            )}

            {activeSection === 'transcripts' && (
              <Box sx={{ overflowY: 'auto' }}>
                {renderTranscriptControls()}
              </Box>
            )}
          </Box>
          </Box>
          {/* END MAIN PANEL */}

          {/* SETTINGS PANEL — stacks horizontally beside the main panel */}
          {settingsOpen && (activeSection === 'cells' || activeSection === 'transcripts') && (
            <Box sx={{
              backgroundColor: theme.palette.background.paper,
              borderLeft: `1px solid ${theme.palette.divider}`,
              boxShadow: 3,
              width: '24vw',
              minWidth: '280px',
              maxWidth: '360px',
              height: '100%',
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
            }}>
              <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', p: 2 }}>
                <Typography variant="h6">Settings</Typography>
                <Tooltip title="Close settings" placement="bottom" arrow>
                  <IconButton onClick={() => setSettingsOpen(false)} size="small">
                    <Icon icon="material-symbols-light:close" width={ICON_WIDTH} height={ICON_HEIGHT} />
                  </IconButton>
                </Tooltip>
              </Box>

              <Box sx={{ flex: 1, overflowY: 'auto', p: 1 }}>
                {activeSection === 'cells' && renderCellsSettings()}

                {activeSection === 'transcripts' && renderTranscriptSettings()}
              </Box>
            </Box>
          )}
        </Box>
      )}
    </>
  );
}
