import React, { useRef } from 'react';
import { Box, IconButton, Tooltip } from '@mui/material';
import { Icon as IconifyIcon } from '@iconify/react';
import { useTheme } from '@mui/material/styles';
import { rgbToHex, hexToRgb } from '../utils/functions';

interface ColorSwatchPickerProps {
    color: [number, number, number];
    onColorChange: (newColor: [number, number, number]) => void;
    disabled?: boolean;
    // hide the static color circle and show only the palette icon trigger
    iconOnly?: boolean;
}

export const ColorSwatchPicker: React.FC<ColorSwatchPickerProps> = ({ color, onColorChange, disabled = false, iconOnly = false }) => {
    const inputRef = useRef<HTMLInputElement>(null);
    const theme = useTheme();

    const handleIconClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (!disabled && inputRef.current) {
            inputRef.current.click();
        }
    };

    return (
        <Box sx={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
            {/* 1. The static visible swatch (hidden in iconOnly mode) */}
            {!iconOnly && (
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
            )}

            {/* 2. The explicit edit icon */}
            {!disabled && (
                <Tooltip enterDelay={250} title="Change color" placement="top" arrow>
                    <IconButton
                        size="small"
                        onClick={handleIconClick}
                        aria-label="Change color"
                        sx={{ p: 0.25, mr: iconOnly ? 0 : 1 }}
                    >
                        <IconifyIcon icon="material-symbols-light:palette-outline" width={20} height={20} />
                    </IconButton>
                </Tooltip>
            )}

            {/* 3. The hidden HTML5 color input */}
            <input
                ref={inputRef}
                type="color"
                value={rgbToHex(color[0], color[1], color[2])}
                onChange={(e) => onColorChange(hexToRgb(e.target.value))}
                onClick={(e) => e.stopPropagation()}
                style={{
                    visibility: 'hidden',
                    position: 'absolute',
                    width: 0,
                    height: 0,
                    colorScheme: theme.palette.mode,
                }}
            />
        </Box>
    );
};