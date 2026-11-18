import type React from 'react';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Box, IconButton, Tooltip } from '@mui/material';
import { Icon as IconifyIcon } from '@iconify/react';
import { useTheme } from '@mui/material/styles';
import { rgbToHex, hexToRgb } from '../utils/functions';
import { TOUCH } from '../ui/touch';

// Generous height of the browser's color popup, so it fits below its anchor.
const PICKER_HEIGHT = 360;

interface ColorSwatchPickerProps {
  color: [number, number, number];
  onColorChange: (newColor: [number, number, number]) => void;
  disabled?: boolean;
  // tooltip / accessible name for the palette button
  label?: string;
  // a single small swatch that opens the picker itself, for dense lists
  compact?: boolean;
}

export const ColorSwatchPicker: React.FC<ColorSwatchPickerProps> = ({
  color,
  onColorChange,
  disabled = false,
  label = 'Change color',
  compact = false,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const rafRef = useRef(0);
  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);
  const theme = useTheme();

  const handleIconClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    const input = inputRef.current;
    if (disabled || !input) return;
    // The browser always opens its picker below the input and doesn't flip it, so for a button
    // near the bottom of the viewport (the last cell type in a long list) anchor the input higher,
    // leaving room for the whole popup.
    const r = e.currentTarget.getBoundingClientRect();
    input.style.left = `${Math.min(Math.max(r.left, 0), window.innerWidth - 1)}px`;
    input.style.top = `${Math.max(Math.min(r.bottom, window.innerHeight - PICKER_HEIGHT), 0)}px`;
    // Open on the next frame: the browser anchors the popup to the input's last rendered
    // position, so opening right away uses where it was before the move.
    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      if (!input.isConnected) return;
      try {
        input.showPicker();
      } catch {
        input.click();
      }
    });
  };

  // Portaled to <body>: the sidebar's backdrop-filter makes it the containing block for
  // position: fixed, which would offset the input (and the popup) by the panel's position.
  const input = createPortal(
    <input
      ref={inputRef}
      type="color"
      value={rgbToHex(color[0], color[1], color[2])}
      onChange={(e) => onColorChange(hexToRgb(e.target.value))}
      onClick={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        opacity: 0,
        pointerEvents: 'none',
        width: 1,
        height: 1,
        border: 0,
        padding: 0,
        colorScheme: theme.palette.mode,
      }}
    />,
    document.body,
  );

  if (compact) {
    return (
      <Box sx={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
        <Tooltip title={disabled ? '' : label} placement="top" arrow>
          <Box
            component="button"
            type="button"
            onClick={handleIconClick}
            disabled={disabled}
            aria-label={label}
            sx={{
              width: 14,
              height: 14,
              p: 0,
              borderRadius: '50%',
              border: '1px solid',
              borderColor: 'rgba(128, 128, 128, 0.5)',
              backgroundColor: `rgb(${color.join(',')})`,
              opacity: disabled ? 0.4 : 1,
              cursor: disabled ? 'default' : 'pointer',
              transition: 'transform 120ms, box-shadow 120ms',
              '&:hover:not(:disabled)': { transform: 'scale(1.2)', boxShadow: 2 },
              '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main' },
              [TOUCH]: { width: 18, height: 18 },
            }}
          />
        </Tooltip>
        {input}
      </Box>
    );
  }

  return (
    <Box sx={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
      {/* 1. The static visible swatch */}
      <Box
        sx={{
          width: 20,
          height: 20,
          borderRadius: '50%',
          backgroundColor: `rgb(${color.join(',')})`,
          border: '1px solid #333',
          opacity: disabled ? 0.4 : 1,
          mr: 0.5,
        }}
      />

      {/* 2. The explicit edit icon */}
      {!disabled && (
        <Tooltip title={label} placement="top" arrow>
          <IconButton
            size="small"
            onClick={handleIconClick}
            aria-label={label}
            sx={{ p: 0.25, mr: 1, [TOUCH]: { px: 0.375, py: 0.75 } }}
          >
            <IconifyIcon icon="material-symbols-light:palette-outline" width={20} height={20} />
          </IconButton>
        </Tooltip>
      )}

      {/* 3. The hidden HTML5 color input */}
      {input}
    </Box>
  );
};
