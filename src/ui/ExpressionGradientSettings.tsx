import { Box, Slider, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';

import { ColorSwatchPicker } from '../components/ColorSwatchPicker';
import type { ChartSide } from '../utils/expressionGradient';

interface ExpressionGradientSettingsProps {
  color: [number, number, number];
  onColorChange: (color: [number, number, number]) => void;
  side: ChartSide;
  onSideChange: (side: ChartSide) => void;
  binUm: number;
  onBinUmChange: (binUm: number) => void;
  // The chart's axes and labels, and its backdrop.
  ink: [number, number, number];
  onInkChange: (color: [number, number, number]) => void;
  backdrop: [number, number, number];
  onBackdropChange: (color: [number, number, number]) => void;
  // 0 to 1.
  backdropOpacity: number;
  onBackdropOpacityChange: (opacity: number) => void;
}

const ROW_SX = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', px: 1 };

// Contents of the second sidebar the expression gradient panel's settings icon opens.
const ExpressionGradientSettings = ({
  color,
  onColorChange,
  side,
  onSideChange,
  binUm,
  onBinUmChange,
  ink,
  onInkChange,
  backdrop,
  onBackdropChange,
  backdropOpacity,
  onBackdropOpacityChange,
}: ExpressionGradientSettingsProps) => (
  <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
    <Box sx={ROW_SX}>
      <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Line color</Typography>
      <ColorSwatchPicker color={color} onColorChange={onColorChange} label="Change line color" />
    </Box>
    <Box sx={ROW_SX}>
      <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Axes and labels</Typography>
      <ColorSwatchPicker
        color={ink}
        onColorChange={onInkChange}
        label="Change axis and label color"
      />
    </Box>
    <Box sx={ROW_SX}>
      <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Chart background</Typography>
      <ColorSwatchPicker
        color={backdrop}
        onColorChange={onBackdropChange}
        label="Change chart background color"
      />
    </Box>
    <Box sx={{ ...ROW_SX, gap: 2 }}>
      <Typography sx={{ whiteSpace: 'nowrap' }}>Background opacity</Typography>
      <Slider
        value={Math.round(backdropOpacity * 100)}
        onChange={(_, v) => onBackdropOpacityChange((v as number) / 100)}
        min={0}
        max={100}
        step={1}
        aria-label="Chart background opacity"
        valueLabelDisplay="auto"
        valueLabelFormat={(v) => `${v}%`}
        sx={{ flexGrow: 1 }}
      />
    </Box>
    <Box sx={ROW_SX}>
      <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Chart side</Typography>
      <ToggleButtonGroup
        color="primary"
        size="small"
        exclusive
        value={side}
        onChange={(_, v) => v && onSideChange(v)}
        aria-label="Chart side"
      >
        <ToggleButton value="left">Left</ToggleButton>
        <ToggleButton value="right">Right</ToggleButton>
      </ToggleButtonGroup>
    </Box>
    <Typography variant="caption" sx={{ color: 'text.secondary', px: 1, mt: -1.5 }}>
      Which side of the line the chart sits on, looking from its first point to its last.
    </Typography>
    <Box sx={{ ...ROW_SX, gap: 2 }}>
      <Typography sx={{ whiteSpace: 'nowrap' }}>Bin size</Typography>
      <Slider
        value={binUm}
        onChange={(_, v) => onBinUmChange(v as number)}
        min={2}
        max={50}
        step={1}
        aria-label="Bin size"
        valueLabelDisplay="auto"
        valueLabelFormat={(v) => `${v} µm`}
        sx={{ flexGrow: 1 }}
      />
    </Box>
    <Typography variant="caption" sx={{ color: 'text.secondary', px: 1, mt: -1.5 }}>
      Cells are averaged in steps of {binUm} µm along the line.
    </Typography>
  </Box>
);

export default ExpressionGradientSettings;
