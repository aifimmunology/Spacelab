import { Box, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';

import { ColorSwatchPicker } from '../components/ColorSwatchPicker';

interface LassoSettingsProps {
  color: [number, number, number];
  onColorChange: (color: [number, number, number]) => void;
  clearFill: boolean;
  onClearFillChange: (clearFill: boolean) => void;
  dashed: boolean;
  onDashedChange: (dashed: boolean) => void;
}

const ROW_SX = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', px: 1 };

// Contents of the second sidebar the lasso panel's settings icon opens.
const LassoSettings = ({
  color,
  onColorChange,
  clearFill,
  onClearFillChange,
  dashed,
  onDashedChange,
}: LassoSettingsProps) => (
  <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
    <Box sx={ROW_SX}>
      <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Lasso color</Typography>
      <ColorSwatchPicker color={color} onColorChange={onColorChange} label="Change lasso color" />
    </Box>
    <Box sx={ROW_SX}>
      <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Selected area</Typography>
      <ToggleButtonGroup
        color="primary"
        size="small"
        exclusive
        value={clearFill ? 'clear' : 'tinted'}
        onChange={(_, v) => v && onClearFillChange(v === 'clear')}
        aria-label="Selected area fill"
      >
        <ToggleButton value="tinted">Tinted</ToggleButton>
        <ToggleButton value="clear">Clear</ToggleButton>
      </ToggleButtonGroup>
    </Box>
    <Box sx={ROW_SX}>
      <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Line</Typography>
      <ToggleButtonGroup
        color="primary"
        size="small"
        exclusive
        value={dashed ? 'dashed' : 'solid'}
        onChange={(_, v) => v && onDashedChange(v === 'dashed')}
        aria-label="Lasso line style"
      >
        <ToggleButton value="solid">Solid</ToggleButton>
        <ToggleButton value="dashed">Dashed</ToggleButton>
      </ToggleButtonGroup>
    </Box>
  </Box>
);

export default LassoSettings;
