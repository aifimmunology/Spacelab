
import React from 'react';
import {
  AppBar,
  Toolbar,
  Typography,
  IconButton,
  Link,
  Box,
  Button
} from '@mui/material';
import { Icon } from '@iconify/react';
import { HEADER_HEIGHT, ICON_WIDTH, ICON_HEIGHT } from '../config/constants';
import InfoDrawer from './drawer';
import { DatasetConfig } from '../config/types';

interface HeaderBarProps {
  theme: any,
  mode: 'light' | 'dark';
  setMode: React.Dispatch<React.SetStateAction<'light' | 'dark'>>;
  title?: string;
  datasetConfig: DatasetConfig;
}


export default function HeaderBar({ theme, mode, setMode, datasetConfig }: HeaderBarProps) {

  return (
    <AppBar position="static"
      sx={{
        height: HEADER_HEIGHT, backgroundColor: mode === 'dark' ? '#000000' : '#003057',
        justifyContent: 'center', borderBottom: `1px solid ${theme.palette.header}`,
      }}>
      <Toolbar disableGutters sx={{ justifyContent: 'space-between', pl: '13px' }}>
        {/* Logo and Title */}
        <Box display="flex" alignItems="center">
          <Box display="flex" alignItems="center" mr={2}>
            <img
              src="https://storage.googleapis.com/aifi-static-assets/logo_imm_graphic_desktop.png"
              alt="AI logo"
              height={28}
              style={{ marginRight: 8 }}
            />
            <img
              src="https://storage.googleapis.com/aifi-static-assets/logo_imm_type_desktop_trimmed.png"
              alt="AI logotype"
              height={28}
            />
          </Box>
          <Typography variant="h6" sx={{ fontFamily: 'monospace' }}>
            {datasetConfig.app_title || 'Spatial Transcriptomics Viewer'}
          </Typography>
        </Box>

        {/* Right-side controls */}
        <Box display="flex" alignItems="center" gap={0}>
          {/* Study Link */}
          <Link
            href="https://explore.allenimmunology.org/"
            target="_blank"
            underline="none"
            color="inherit"
            sx={{ display: 'flex', alignItems: 'center' }}
          >
            <Icon icon="fluent:document-one-page-beaker-16-regular" height={ICON_HEIGHT} />
            Study Overview
          </Link>

          {/* Dark Mode Toggle */}
          <IconButton
            onClick={() => setMode((prev: 'light' | 'dark') => (prev === 'light' ? 'dark' : 'light'))}
            sx={{ color: 'white', }}>
            <Icon icon={mode === 'dark' ? 'ph:sun' : 'ph:moon'} height={ICON_HEIGHT}
            />
          </IconButton>

          {/* Help Button */}
          <InfoDrawer datasetConfig={datasetConfig} />

        </Box>
      </Toolbar>
    </AppBar>
  );
}