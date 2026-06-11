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

import { keyframes } from '@mui/system';

import { HEADER_HEIGHT, ICON_WIDTH, ICON_HEIGHT, ALLEN_COLORS } from '../config/constants';
import InfoDrawer from './Drawer';
import { DatasetConfig } from '../config/types';

interface HeaderBarProps {
  theme: any,
  mode: 'light' | 'dark';
  setMode: React.Dispatch<React.SetStateAction<'light' | 'dark'>>;
  title?: string;
  datasetConfig: DatasetConfig;
  isTissueSelected: boolean;
}

// 1. Dynamically generate the CSS keyframe string based on the array length
const generatePulseKeyframes = () => {
  const numColors = ALLEN_COLORS.length;
  let frames = '';

  // Go from 0 to numColors so that the 100% mark loops perfectly back to index 0
  for (let i = 0; i <= numColors; i++) {
    const percent = (i / numColors) * 100;
    const color = ALLEN_COLORS[i % numColors];
    frames += `${percent}% { color: rgb(${color[0]}, ${color[1]}, ${color[2]}); }\n`;
  }

  return frames;
};

// 2. Inject the dynamic string into the keyframes utility
const pulseColors = keyframes`
  ${generatePulseKeyframes()}
`;

export const PulsingText = ({ children = 'immunology/' }: { children?: React.ReactNode }) => {
  return (
    <Typography
      component="span"
      variant="inherit"
      sx={{
        animation: `${pulseColors} 30s linear infinite`,
        fontWeight: 'bold'
      }}
    >
      {children}
    </Typography>
  );
};


export default function HeaderBar({ theme, mode, setMode, datasetConfig, isTissueSelected }: HeaderBarProps) {

  return (
    <AppBar position="static"
      sx={{
        height: HEADER_HEIGHT, backgroundColor: '#000000',
        justifyContent: 'center', borderBottom: `1px solid ${theme.palette.header}`,
      }}>
      <Toolbar disableGutters sx={{ justifyContent: 'space-between', pl: '13px' }}>
        {/* Logo and Title */}
        <Box sx={{ display: 'flex', alignItems: 'center' }}>
          <Box sx={{ display: 'flex', alignItems: 'center', mr: 2 }}>
            <img
              src="ai-new-logo.png"
              alt="AI logo"
              height={42}
              style={{ marginRight: 0 }}
            />
          </Box>
          <Typography variant="h6">
            {/*<PulsingText />{datasetConfig.app_title || 'spatial transcriptomics viewer'}*/}
            <PulsingText />{'spatial transcriptomics viewer'}
          </Typography>
        </Box>

        {/* Right-side controls */}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0 }}>
          {/* Study Link */}
          {/* <Link
            href="https://explore.allenimmunology.org/"
            target="_blank"
            underline="none"
            color="inherit"
            sx={{ display: 'flex', alignItems: 'center' }}
          >
            <Icon icon="fluent:document-one-page-beaker-16-regular" height={ICON_HEIGHT} />
            Study Overview
          </Link> */}

          {/* Dark Mode Toggle */}
          <IconButton
            onClick={() => setMode((prev: 'light' | 'dark') => (prev === 'light' ? 'dark' : 'light'))}
            sx={{ color: 'white', }}>
            <Icon icon={mode === 'dark' ? 'ph:sun' : 'ph:moon'} height={ICON_HEIGHT}
            />
          </IconButton>

          {/* Help Button */}
          <InfoDrawer datasetConfig={datasetConfig} isTissueSelected={isTissueSelected} />

        </Box>
      </Toolbar>
    </AppBar>
  );
}