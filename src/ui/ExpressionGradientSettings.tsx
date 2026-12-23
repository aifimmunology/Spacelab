import {
  Box,
  Divider,
  Slider,
  Switch,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';

import { ColorSwatchPicker } from '../components/ColorSwatchPicker';
import {
  type CategoryStyle,
  type ChartSide,
  MAX_BIN_UM,
  MAX_WIDTH_UM,
  MIN_BIN_UM,
} from '../utils/expressionGradient';

interface ExpressionGradientSettingsProps {
  color: [number, number, number];
  onColorChange: (color: [number, number, number]) => void;
  // The band's dashed edges.
  bandEdge: [number, number, number];
  onBandEdgeChange: (color: [number, number, number]) => void;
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
  // The band of cells around the line.
  widthUm: number;
  onWidthUmChange: (widthUm: number) => void;
  // How cell types are drawn.
  categoryStyle: CategoryStyle;
  onCategoryStyleChange: (style: CategoryStyle) => void;
  // Thin lines at the bin edges, across the band and the chart.
  showGrid: boolean;
  onShowGridChange: (show: boolean) => void;
}

const ROW_SX = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', px: 1 };
const CAPTION_SX = { color: 'text.secondary', px: 1, mt: -1.5 } as const;
const VALUE_SX = { minWidth: 56, textAlign: 'right', fontVariantNumeric: 'tabular-nums' } as const;

// Contents of the second sidebar the expression gradient panel's settings icon opens.
const ExpressionGradientSettings = ({
  color,
  onColorChange,
  bandEdge,
  onBandEdgeChange,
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
  widthUm,
  onWidthUmChange,
  categoryStyle,
  onCategoryStyleChange,
  showGrid,
  onShowGridChange,
}: ExpressionGradientSettingsProps) => {
  const shownWidth = Math.min(widthUm, MAX_WIDTH_UM);
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      {/* What is plotted: changing these re-bins or redraws the data. */}
      <Box sx={ROW_SX}>
        <Typography>Band width</Typography>
      </Box>
      <Box sx={{ ...ROW_SX, gap: 2, mt: -1.5 }}>
        <Slider
          value={shownWidth}
          onChange={(_, v) => onWidthUmChange(v as number)}
          min={1}
          max={MAX_WIDTH_UM}
          step={1}
          aria-label="Line width"
          valueLabelDisplay="auto"
          valueLabelFormat={(v) => `${v} µm`}
          sx={{ flexGrow: 1 }}
        />
        <Typography noWrap sx={VALUE_SX}>
          {shownWidth} µm
        </Typography>
      </Box>
      <Typography variant="caption" sx={CAPTION_SX}>
        Cells whose center is inside this band are included. Max {MAX_WIDTH_UM} µm.
      </Typography>
      <Box sx={ROW_SX}>
        <Typography>Bin size</Typography>
      </Box>
      <Box sx={{ ...ROW_SX, gap: 2, mt: -1.5 }}>
        <Slider
          value={binUm}
          onChange={(_, v) => onBinUmChange(v as number)}
          min={MIN_BIN_UM}
          max={MAX_BIN_UM}
          step={1}
          aria-label="Bin size"
          valueLabelDisplay="auto"
          valueLabelFormat={(v) => `${v} µm`}
          sx={{ flexGrow: 1 }}
        />
        <Typography noWrap sx={VALUE_SX}>
          {binUm} µm
        </Typography>
      </Box>
      <Typography variant="caption" sx={CAPTION_SX}>
        Cells are averaged in steps of {binUm} µm along the line. Max {MAX_BIN_UM} µm.
      </Typography>
      <Box sx={ROW_SX}>
        <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Cell type chart</Typography>
        <ToggleButtonGroup
          color="primary"
          size="small"
          exclusive
          value={categoryStyle}
          onChange={(_, v) => v && onCategoryStyleChange(v)}
          aria-label="Cell type chart style"
        >
          <ToggleButton value="lines" aria-label="One line per cell type">
            Lines
          </ToggleButton>
          <ToggleButton value="stacked" aria-label="Stacked proportions">
            Stacked
          </ToggleButton>
        </ToggleButtonGroup>
      </Box>
      <Typography variant="caption" sx={CAPTION_SX}>
        One line per cell type, or stacked areas that fill each bin to 100%.
      </Typography>
      <Divider />
      {/* How the chart looks. */}
      <Box sx={ROW_SX}>
        <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Grid lines</Typography>
        <Switch
          checked={showGrid}
          onChange={(_, v) => onShowGridChange(v)}
          slotProps={{ input: { 'aria-label': 'Grid lines at the bin edges' } }}
        />
      </Box>
      <Typography variant="caption" sx={CAPTION_SX}>
        Thin lines at each bin edge, across the band and the chart.
      </Typography>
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
      <Box sx={ROW_SX}>
        <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Line color</Typography>
        <ColorSwatchPicker color={color} onColorChange={onColorChange} label="Change line color" />
      </Box>
      <Box sx={ROW_SX}>
        <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Band outline</Typography>
        <ColorSwatchPicker
          color={bandEdge}
          onColorChange={onBandEdgeChange}
          label="Change band outline color"
        />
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
    </Box>
  );
};

export default ExpressionGradientSettings;
