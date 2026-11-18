import * as React from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  IconButton,
  InputAdornment,
  Slider,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import { Icon } from '@iconify/react';
import { saveAs } from 'file-saver';

import { ICON_HEIGHT, ICON_WIDTH } from '../config/constants';
import type { GeneGroup } from '../utils/geneGroups';
import {
  MAX_PATH_POINTS,
  MAX_WIDTH_CELLS,
  MAX_WIDTH_UM,
  type GradientBins,
  type WidthMode,
} from '../utils/expressionGradient';
import { annotationFieldSx } from './dropdownStyle';
import { GeneGroupSection } from './GeneGroups';
import { type GeneOption, GeneOptionRow, useGeneSections } from './UmapMenu';
import { segmentedToggleSx } from './segmented';

// Past this many genes the list gets a filter field.
const FILTER_AT = 8;
const ACTION_SX = { p: 0.5, color: 'text.secondary' } as const;

const safeFileName = (stem: string) => stem.replace(/[^\w.-]+/g, '_');

interface ExpressionGradientMenuProps {
  cellsReady: boolean;
  drawing: boolean;
  onToggleDrawing: () => void;
  hasLine: boolean;
  onClear: () => void;
  widthMode: WidthMode;
  onWidthModeChange: (mode: WidthMode) => void;
  width: number;
  onWidthChange: (width: number) => void;
  // The genes added in the Transcripts menu, one of them chosen.
  options: GeneOption[];
  geneGroups: GeneGroup[];
  groupOpen: Record<string, boolean>;
  setGroupOpen: (action: (prev: Record<string, boolean>) => Record<string, boolean>) => void;
  onOpenTranscripts: () => void;
  // What the line found: null until it has; a status line while it works.
  status: string | null;
  error: string | null;
  cellCount: number | null;
  lengthUm: number | null;
  bins: GradientBins | null;
  umPerUnit: number;
  gene: string | null;
  fileStem: string;
}

// Sidebar panel for expression gradients: draw a path, set the band of cells it takes,
// pick the gene whose expression is charted along it.
export function ExpressionGradientMenu({
  cellsReady,
  drawing,
  onToggleDrawing,
  hasLine,
  onClear,
  widthMode,
  onWidthModeChange,
  width,
  onWidthChange,
  options,
  geneGroups,
  groupOpen,
  setGroupOpen,
  onOpenTranscripts,
  status,
  error,
  cellCount,
  lengthUm,
  bins,
  umPerUnit,
  gene,
  fileStem,
}: ExpressionGradientMenuProps) {
  const [filter, setFilter] = React.useState('');
  const [listScrolled, setListScrolled] = React.useState(false);
  const query = filter.trim().toLowerCase();
  const shown = React.useMemo(
    () => (query ? options.filter((o) => o.label.toLowerCase().includes(query)) : options),
    [options, query],
  );
  const sections = useGeneSections(geneGroups, shown);
  const toggleGroup = React.useCallback(
    (key: string, open: boolean) => setGroupOpen((prev) => ({ ...prev, [key]: !open })),
    [setGroupOpen],
  );
  const isOpen = (key: string) => !!query || (groupOpen[key] ?? true);

  if (options.length === 0) {
    return (
      <Box sx={{ px: 2, pt: 2, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        <Alert severity="info">
          Add genes in the Transcripts menu first. Their expression can then be plotted along a line
          drawn on the tissue.
        </Alert>
        <Button
          variant="outlined"
          onClick={onOpenTranscripts}
          disableElevation
          startIcon={
            <Icon icon="material-symbols-light:genetics" width={ICON_WIDTH} height={ICON_HEIGHT} />
          }
          sx={{ borderRadius: '10px', textTransform: 'none' }}
        >
          Open the Transcripts menu
        </Button>
      </Box>
    );
  }

  const max = widthMode === 'um' ? MAX_WIDTH_UM : MAX_WIDTH_CELLS;
  const unit = widthMode === 'um' ? 'µm' : width === 1 ? 'cell' : 'cells';

  const download = () => {
    if (!bins || !gene) return;
    const binUm = bins.width * umPerUnit;
    const rows = Array.from(bins.n, (n, b) =>
      [
        (b * binUm).toFixed(2),
        ((b + 1) * binUm).toFixed(2),
        n,
        n > 0 ? bins.mean[b] : '',
        n > 0 ? bins.se[b] : '',
      ].join(','),
    );
    const blob = new Blob(
      [`start_um,end_um,n_cells,mean_${gene},se_${gene}\n${rows.join('\n')}\n`],
      { type: 'text/csv;charset=utf-8' },
    );
    saveAs(blob, `${safeFileName(`${fileStem}_${gene}`)}_gradient.csv`);
  };

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      <Box
        sx={{
          flexShrink: 0,
          px: 2,
          pt: 2,
          pb: 1.5,
          display: 'flex',
          flexDirection: 'column',
          gap: 1.5,
          borderBottom: '1px solid',
          borderColor: listScrolled ? 'divider' : 'transparent',
          transition: 'border-color 150ms',
        }}
      >
        {!cellsReady && (
          <Alert severity="info" icon={<CircularProgress size={16} />} sx={{ py: 0 }}>
            Cell outlines are still loading.
          </Alert>
        )}

        <Box>
          <Button
            fullWidth
            variant={drawing ? 'contained' : 'outlined'}
            disabled={!cellsReady}
            onClick={onToggleDrawing}
            disableElevation
            startIcon={
              <Icon
                icon="material-symbols-light:edit-line-outline-rounded"
                width={ICON_WIDTH}
                height={ICON_HEIGHT}
              />
            }
            sx={{ borderRadius: '10px', textTransform: 'none' }}
          >
            {drawing ? 'Drawing… click to cancel' : hasLine ? 'Draw a new line' : 'Draw line'}
          </Button>
          <Typography
            variant="caption"
            sx={{ display: 'block', color: 'text.secondary', mt: 0.75, px: 0.5 }}
          >
            Display gene expression along a drawn line. Click to place up to {MAX_PATH_POINTS}{' '}
            points to define the line or curve. Double-click or press Enter when finished. Backspace
            to remove the last point. Esc or reclick the draw button to cancel drawing. Drawing a
            new line replaces previous line.
          </Typography>
          <Typography
            variant="caption"
            sx={{ display: 'block', color: 'text.secondary', mt: 0.5, px: 0.5 }}
          >
            The line is not kept in saved views, share links or presets.
          </Typography>
        </Box>

        <Box>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
            <Typography
              variant="caption"
              sx={{ flexShrink: 0, color: 'text.secondary', fontWeight: 600 }}
            >
              Width in
            </Typography>
            <ToggleButtonGroup
              exclusive
              size="small"
              value={widthMode}
              onChange={(_, v) => v && onWidthModeChange(v)}
              aria-label="Line width unit"
              sx={segmentedToggleSx}
            >
              <ToggleButton value="um" aria-label="Width in micrometers">
                µm
              </ToggleButton>
              <ToggleButton value="cells" aria-label="Width in cells">
                Cells
              </ToggleButton>
            </ToggleButtonGroup>
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, px: 0.5, mt: 0.5 }}>
            <Slider
              value={Math.min(width, max)}
              onChange={(_, v) => onWidthChange(v as number)}
              min={1}
              max={max}
              step={1}
              aria-label="Line width"
              valueLabelDisplay="auto"
              sx={{ flexGrow: 1 }}
            />
            <Typography
              variant="body2"
              noWrap
              sx={{ minWidth: 56, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}
            >
              {Math.min(width, max)} {unit}
            </Typography>
          </Box>
          <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', px: 0.5 }}>
            Cells whose center is inside this band are included. Max {max}{' '}
            {widthMode === 'um' ? 'µm' : 'cells'}
            {widthMode === 'cells' ? ', measured with the average cell size' : ''}.
          </Typography>
        </Box>

        {error && <Alert severity="error">{error}</Alert>}
        {!error && status && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <CircularProgress size={16} />
            <Typography variant="body2">{status}</Typography>
          </Box>
        )}
        {hasLine && cellCount !== null && lengthUm !== null && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Typography component="div" sx={{ flex: 1, minWidth: 0 }} noWrap>
              <Box component="span" sx={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                {cellCount.toLocaleString()}
              </Box>{' '}
              <Box component="span" sx={{ fontSize: '0.8rem', color: 'text.secondary' }}>
                {cellCount === 1 ? 'cell' : 'cells'} along {Math.round(lengthUm).toLocaleString()}{' '}
                µm
              </Box>
            </Typography>
            <Tooltip title="Download the gradient (CSV)" arrow>
              <span>
                <IconButton
                  size="small"
                  onClick={download}
                  disabled={!bins}
                  aria-label="Download the gradient"
                  sx={ACTION_SX}
                >
                  <Icon icon="material-symbols-light:download" width={20} height={20} />
                </IconButton>
              </span>
            </Tooltip>
            <Tooltip title="Remove the line" arrow>
              <IconButton
                size="small"
                onClick={onClear}
                aria-label="Remove the line"
                sx={ACTION_SX}
              >
                <Icon icon="material-symbols-light:delete-outline" width={20} height={20} />
              </IconButton>
            </Tooltip>
          </Box>
        )}
        {hasLine && cellCount === 0 && (
          <Typography variant="caption" sx={{ color: 'text.secondary', px: 0.5 }}>
            No cells in the band. Widen it, or draw the line over cells.
          </Typography>
        )}

        {options.length > FILTER_AT && (
          <TextField
            size="small"
            fullWidth
            placeholder={`Filter ${options.length} genes`}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setFilter('')}
            slotProps={{
              htmlInput: { 'aria-label': 'Filter genes' },
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <Icon icon="material-symbols-light:search" width={18} height={18} />
                  </InputAdornment>
                ),
              },
            }}
            sx={[annotationFieldSx, { '& input': { py: 0.75, fontSize: '0.8125rem' } }]}
          />
        )}
      </Box>

      <Box
        onScroll={(e) => setListScrolled(e.currentTarget.scrollTop > 0)}
        sx={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          scrollbarWidth: 'thin',
          px: 2,
          pt: 0.5,
          pb: 2,
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, px: 0.5, mb: 0.5 }}>
          <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 600 }}>
            Gene
          </Typography>
          <Tooltip
            arrow
            title="The genes added in the Transcripts menu. Click one to chart its per-cell expression along the line."
          >
            <Box sx={{ display: 'flex', color: 'text.disabled' }}>
              <Icon icon="material-symbols-light:info-outline" width={15} height={15} />
            </Box>
          </Tooltip>
        </Box>
        {shown.length === 0 && (
          <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', px: 0.5 }}>
            No genes match “{filter.trim()}”.
          </Typography>
        )}
        {sections
          ? sections.map(({ key, rows, group, selected, composition }, gi) => {
              const open = isOpen(key);
              return (
                <GeneGroupSection
                  key={key}
                  groupKey={key}
                  group={group}
                  index={gi}
                  selected={selected}
                  open={open}
                  onToggleOpen={toggleGroup}
                  total={0}
                  composition={composition}
                >
                  {open &&
                    rows.map((o, i) => (
                      <GeneOptionRow
                        key={`${key}:${o.key}`}
                        option={o}
                        index={i}
                        ariaLabel={`Plot ${o.label} along the line`}
                      />
                    ))}
                </GeneGroupSection>
              );
            })
          : shown.map((o, i) => (
              <GeneOptionRow
                key={o.key}
                option={o}
                index={i}
                ariaLabel={`Plot ${o.label} along the line`}
              />
            ))}
      </Box>
    </Box>
  );
}
