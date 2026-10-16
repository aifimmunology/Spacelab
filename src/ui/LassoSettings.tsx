import { Box, Typography } from '@mui/material';

import { ColorSwatchPicker } from '../components/ColorSwatchPicker';

interface LassoSettingsProps {
  color: [number, number, number];
  onColorChange: (color: [number, number, number]) => void;
}

// Contents of the second sidebar the lasso panel's settings icon opens.
const LassoSettings = ({ color, onColorChange }: LassoSettingsProps) => (
  <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', px: 1 }}>
    <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Lasso color</Typography>
    <ColorSwatchPicker color={color} onColorChange={onColorChange} label="Change lasso color" />
  </Box>
);

export default LassoSettings;
