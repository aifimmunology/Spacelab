import * as React from 'react';
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Checkbox,
  CircularProgress,
  Collapse,
  IconButton,
  InputAdornment,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import { Icon } from '@iconify/react';

import ProportionBarRow from '../components/ProportionBarRow';
import { ICON_HEIGHT, ICON_WIDTH } from '../config/constants';
import type { GeneGroup } from '../utils/geneGroups';
import { MAX_PATH_POINTS } from '../utils/expressionGradient';
import { annotationFieldSx } from './dropdownStyle';
import { GeneGroupSection } from './GeneGroups';
import { type GeneOption, GeneOptionRow, useGeneSections } from './UmapMenu';
import { segmentedToggleSx } from './segmented';
import { statCardSx } from './statCard';
import { TOUCH } from './touch';

// Past this many genes the list gets a filter field.
const FILTER_AT = 8;
const ACTION_SX = { p: 0.5, color: 'text.secondary' } as const;
const OUTLINED_SX = { borderRadius: '10px', textTransform: 'none' } as const;
const LIST_HEADER_SX = { color: 'text.secondary', fontWeight: 600 } as const;

// What the chart along the line shows: a gene's expression, or the Cells layer's annotation.
export type ChartMode = 'gene' | 'celltypes';

// One cell type in the band, in chart order.
export interface LegendEntry {
  slot: number;
  label: string;
  color: [number, number, number];
  count: number;
  // Fraction of the band's cells.
  share?: number;
}

const formatShare = (share: number) => {
  const pct = share * 100;
  return pct > 0 && pct < 0.1 ? '<0.1%' : `${pct < 10 ? pct.toFixed(1) : Math.round(pct)}%`;
};

interface ExpressionGradientMenuProps {
  cellsReady: boolean;
  drawing: boolean;
  onToggleDrawing: () => void;
  // The drawing instructions under the draw button are shown, not collapsed.
  helpOpen: boolean;
  onHelpOpenChange: (open: boolean) => void;
  hasLine: boolean;
  onClear: () => void;
  mode: ChartMode;
  onModeChange: (mode: ChartMode) => void;
  // Why the gene chart can't be drawn for this tissue; null if it can.
  geneDisabledReason: string | null;
  // The genes added in the Transcripts menu, one of them chosen.
  options: GeneOption[];
  geneGroups: GeneGroup[];
  groupOpen: Record<string, boolean>;
  setGroupOpen: (action: (prev: Record<string, boolean>) => Record<string, boolean>) => void;
  onOpenTranscripts: () => void;
  // The Cells layer's annotation, charted in cell-types mode.
  annotationLabel: string | null;
  annotationContinuous: boolean;
  legend: LegendEntry[] | null;
  // The types unchecked in the list, left out of the chart; and ways to check them.
  hiddenTypes: ReadonlySet<string>;
  onToggleType: (label: string, show: boolean) => void;
  onShowAllTypes: (show: boolean) => void;
  onOpenCells: () => void;
  // The band width and bin size as set ("50 µm", 25), and a way to change them.
  widthText: string;
  binUm: number;
  onOpenSettings: () => void;
  // What the line found: null until it has; a status line while it works.
  status: string | null;
  error: string | null;
  cellCount: number | null;
  lengthUm: number | null;
  // Saves the binned chart as CSV; null while there is none.
  onDownload: (() => void) | null;
}

// The list's heading, with an optional note (or action) at the end of the row.
function ListHeader({
  label,
  note,
  start,
}: {
  label: string;
  note?: React.ReactNode;
  // A control before the label, such as the cell types' check all.
  start?: React.ReactNode;
}) {
  return (
    <Box
      sx={{
        display: 'flex',
        alignItems: start ? 'center' : 'baseline',
        gap: start ? 0.5 : 1,
        px: start ? 0 : 0.5,
        mb: 0.5,
        minHeight: 20,
      }}
    >
      {start}
      <Typography variant="caption" noWrap sx={{ ...LIST_HEADER_SX, flex: 1, minWidth: 0 }}>
        {label}
      </Typography>
      {typeof note === 'string' ? (
        <Typography variant="caption" sx={{ color: 'text.secondary', flexShrink: 0 }}>
          {note}
        </Typography>
      ) : (
        note
      )}
    </Box>
  );
}

// An empty list: what to do first, and a button that goes there.
function EmptyState({
  text,
  action,
  icon,
  onAction,
}: {
  text: string;
  action: string;
  icon: string;
  onAction: () => void;
}) {
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, pt: 0.5 }}>
      <Alert severity="info">{text}</Alert>
      <Button
        variant="outlined"
        onClick={onAction}
        startIcon={<Icon icon={icon} width={ICON_WIDTH} height={ICON_HEIGHT} />}
        sx={OUTLINED_SX}
      >
        {action}
      </Button>
    </Box>
  );
}

// Sidebar panel for expression gradients: what to chart, the line, and the list of
// genes or cell types. The band width and chart style live in the panel's settings.
export function ExpressionGradientMenu({
  cellsReady,
  drawing,
  onToggleDrawing,
  helpOpen,
  onHelpOpenChange,
  hasLine,
  onClear,
  mode,
  onModeChange,
  geneDisabledReason,
  options,
  geneGroups,
  groupOpen,
  setGroupOpen,
  onOpenTranscripts,
  annotationLabel,
  annotationContinuous,
  legend,
  hiddenTypes,
  onToggleType,
  onShowAllTypes,
  onOpenCells,
  widthText,
  binUm,
  onOpenSettings,
  status,
  error,
  cellCount,
  lengthUm,
  onDownload,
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

  // Like the cell types, the genes are listed once there is a line to chart them along.
  const showGenes = mode === 'gene' && options.length > 0 && hasLine;
  const showTypes = mode === 'celltypes' && !!annotationLabel;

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
        <Box>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
            <Button
              fullWidth
              variant={drawing ? 'contained' : 'outlined'}
              disabled={!cellsReady}
              onClick={onToggleDrawing}
              startIcon={
                <Icon
                  icon="material-symbols-light:elevation-outline-rounded"
                  width={ICON_WIDTH}
                  height={ICON_HEIGHT}
                />
              }
              sx={OUTLINED_SX}
            >
              {drawing ? 'Drawing… click to cancel' : hasLine ? 'Draw a new line' : 'Draw line'}
            </Button>
          </Box>

          {/* How to use this tool: collapsed to start. */}
          <ButtonBase
            onClick={() => onHelpOpenChange(!helpOpen)}
            aria-expanded={helpOpen}
            aria-controls="gradient-draw-help"
            sx={{
              mt: 0.25,
              px: 0.5,
              py: 0.25,
              gap: 0.25,
              borderRadius: 1,
              typography: 'caption',
              color: 'text.secondary',
              fontWeight: 600,
            }}
          >
            <Icon
              icon="material-symbols-light:chevron-right"
              width={16}
              height={16}
              style={{
                transform: helpOpen ? 'rotate(90deg)' : 'none',
                transition: 'transform 180ms',
              }}
            />
            How to use this tool
            <Icon
              icon="material-symbols-light:info-outline-rounded"
              width={16}
              height={16}
              // Centered on the line box it sits low: the label has no descenders, so its
              // letters ride above the box's middle.
              style={{ marginLeft: 2, position: 'relative', top: -1.5 }}
              aria-hidden
            />
          </ButtonBase>
          <Collapse in={helpOpen} id="gradient-draw-help">
            <Typography
              variant="caption"
              sx={{ display: 'block', color: 'text.secondary', px: 0.5, pt: 0.25 }}
            >
              {mode === 'gene'
                ? 'Display gene expression along a drawn line.'
                : 'Display the cell types along a drawn line.'}{' '}
              Click to place up to {MAX_PATH_POINTS} points to define the line or curve.
              Double-click or press Enter when finished. Backspace to remove the last point. Esc or
              reclick the draw button to cancel drawing. Drawing a new line replaces previous line.
            </Typography>
            <Typography
              variant="caption"
              sx={{ display: 'block', color: 'text.secondary', px: 0.5, mt: 0.5 }}
            >
              The line is not kept in saved views, share links or presets.
            </Typography>
            <Typography
              variant="caption"
              sx={{ display: 'block', color: 'text.secondary', px: 0.5, mt: 0.5 }}
            >
              Band width {widthText}, bins of {binUm} µm. Change them in the{' '}
              <ButtonBase
                onClick={onOpenSettings}
                sx={{
                  font: 'inherit',
                  color: 'primary.main',
                  fontWeight: 600,
                  verticalAlign: 'baseline',
                  borderRadius: 0.5,
                }}
              >
                settings
              </ButtonBase>
              .
            </Typography>
          </Collapse>

          {hasLine && cellCount !== null && lengthUm !== null && (
            <Box
              sx={(theme) => ({
                display: 'flex',
                alignItems: 'center',
                gap: 0.5,
                mt: 1,
                ...statCardSx(theme),
                // The icon buttons' own padding stands in for the card's, as in the lasso.
                pr: 1,
              })}
            >
              <Typography
                variant="body2"
                noWrap
                sx={{ flex: 1, minWidth: 0, color: 'text.secondary' }}
              >
                <Box
                  component="span"
                  sx={{
                    fontWeight: 700,
                    color: 'text.primary',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {cellCount.toLocaleString()}
                </Box>{' '}
                {cellCount === 1 ? 'cell' : 'cells'} · {Math.round(lengthUm).toLocaleString()} µm
                distance
              </Typography>
              <Tooltip title="Download the gradient (CSV)" arrow>
                <span>
                  <IconButton
                    size="small"
                    onClick={onDownload ?? undefined}
                    disabled={!onDownload}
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
            <Typography
              variant="caption"
              sx={{ display: 'block', color: 'text.secondary', px: 0.5 }}
            >
              No cells in the band. Widen it in the settings, or draw the line over cells.
            </Typography>
          )}
        </Box>

        {!cellsReady && (
          <Alert severity="info" icon={<CircularProgress size={16} />} sx={{ py: 0 }}>
            Cell outlines are still loading.
          </Alert>
        )}

        {/* A row, so the toggle's flexGrow fills the width rather than the height. */}
        <Box sx={{ display: 'flex' }}>
          <ToggleButtonGroup
            exclusive
            size="small"
            value={mode}
            onChange={(_, v) => v && onModeChange(v)}
            aria-label="What to chart along the line"
            sx={segmentedToggleSx}
          >
            <ToggleButton value="gene" aria-label="Chart a gene" disabled={!!geneDisabledReason}>
              Genes
            </ToggleButton>
            <ToggleButton value="celltypes" aria-label="Chart cell types">
              Cell types
            </ToggleButton>
          </ToggleButtonGroup>
        </Box>

        {error && <Alert severity="error">{error}</Alert>}
        {!error && status && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 0.5 }}>
            <CircularProgress size={14} />
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              {status}
            </Typography>
          </Box>
        )}

        {showGenes && options.length > FILTER_AT && (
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
          pt: 1,
          pb: 2,
        }}
      >
        {mode === 'gene' && options.length === 0 && (
          <EmptyState
            text="Add genes in the Transcripts menu first. Their expression can then be plotted along the line, or switch to Cell types to chart the cells."
            action="Open the Transcripts menu"
            icon="material-symbols-light:genetics"
            onAction={onOpenTranscripts}
          />
        )}
        {mode === 'celltypes' && !annotationLabel && (
          <EmptyState
            text="Select a cell annotation in the Cells layer to chart it along the line."
            action="Open the Cells menu"
            icon="material-symbols-light:scatter-plot-outline"
            onAction={onOpenCells}
          />
        )}

        {showTypes && (
          <>
            <ListHeader
              label={annotationLabel}
              start={
                !annotationContinuous && legend && legend.length > 0 ? (
                  <CheckAllButton
                    allChecked={!legend.some((e) => hiddenTypes.has(e.label))}
                    onShowAll={onShowAllTypes}
                  />
                ) : undefined
              }
              note={annotationContinuous ? 'mean ± SE' : legend ? 'share of cells' : undefined}
            />
            <CellTypesLegend
              legend={legend}
              hiddenTypes={hiddenTypes}
              onToggleType={onToggleType}
            />
          </>
        )}

        {showGenes && (
          <>
            <ListHeader label="Gene" />
            {shown.length === 0 && (
              <Typography
                variant="caption"
                sx={{ display: 'block', color: 'text.secondary', px: 0.5 }}
              >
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
          </>
        )}
      </Box>
    </Box>
  );
}

// Checks or unchecks every type at once: the Cells layer legend's control.
function CheckAllButton({
  allChecked,
  onShowAll,
}: {
  allChecked: boolean;
  onShowAll: (show: boolean) => void;
}) {
  const label = allChecked ? 'Uncheck all' : 'Check all';
  return (
    <Tooltip title={label}>
      <IconButton
        size="small"
        // Same padding as the row checkboxes, so the icon lines up above them.
        sx={{ p: 0.25, [TOUCH]: { p: 0.75 } }}
        aria-label={label}
        onClick={() => onShowAll(!allChecked)}
      >
        <Icon
          icon={
            allChecked
              ? 'material-symbols-light:indeterminate-check-box-outline'
              : 'material-symbols-light:check-box-outline-rounded'
          }
          width={20}
          height={20}
        />
      </IconButton>
    </Tooltip>
  );
}

// Cell-types mode's list: the types in the band, in chart order, drawn like the Cells
// layer legend. Unchecking a type leaves it out of the chart; the rest stay put.
function CellTypesLegend({
  legend,
  hiddenTypes,
  onToggleType,
}: Pick<ExpressionGradientMenuProps, 'legend' | 'hiddenTypes' | 'onToggleType'>) {
  if (!legend || legend.length === 0) return null;
  return (
    <Box
      component="ul"
      aria-label="Cell types along the line"
      sx={{ m: 0, p: 0, listStyle: 'none' }}
    >
      {legend.map((e) => {
        const shown = !hiddenTypes.has(e.label);
        const pct = (e.share ?? 0) * 100;
        const share = formatShare(e.share ?? 0);
        return (
          <Box
            component="li"
            key={e.slot}
            sx={{
              height: 22,
              display: 'flex',
              alignItems: 'center',
              mb: 0.25,
              [TOUCH]: { height: 34 },
            }}
          >
            <Checkbox
              checked={shown}
              onChange={(ev) => onToggleType(e.label, ev.target.checked)}
              size="small"
              slotProps={{ input: { 'aria-label': `Show ${e.label} along the line` } }}
              sx={{ p: 0.25, mr: 0.25, flexShrink: 0, [TOUCH]: { px: 0.375, py: 0.75 } }}
            />
            <ProportionBarRow
              label={e.label}
              detail={`(${e.count.toLocaleString()}) (${share})`}
              widthPct={pct}
              color={e.color}
              dimmed={!shown}
              tooltip={`${e.label} (${e.count.toLocaleString()} | ${share})`}
            />
          </Box>
        );
      })}
    </Box>
  );
}
