import React from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  IconButton,
  InputAdornment,
  MenuItem,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import { Icon } from '@iconify/react';
import { saveAs } from 'file-saver';

import ContinuousColorBar from '../components/ContinuousColorBar';
import ProportionBarRow from '../components/ProportionBarRow';
import ValueHistogram from '../components/ValueHistogram';
import { ICON_HEIGHT, ICON_WIDTH } from '../config/constants';
import AnimatedNumber from './AnimatedNumber';
import { annotationFieldSx } from './dropdownStyle';
import { bump, enter } from './motion';
import { segmentedToggleSx } from './segmented';

export interface LassoBar {
  key: string;
  label: string;
  count: number;
  color: [number, number, number];
  // Scaled up from a downsampled gene rather than counted outright.
  estimated?: boolean;
  loading?: boolean;
}

// A chart under the selection summary: bars, a histogram, or a hint about what to
// select to get one.
export type LassoChart =
  | {
      kind: 'bars';
      title: string;
      // proportion: each bar is its share of the total; count: scaled to the largest.
      mode: 'proportion' | 'count';
      bars: LassoBar[];
      note?: string;
    }
  | {
      kind: 'histogram';
      title: string;
      // The selected cells' values, binned over `range` and coloured along `stops`.
      // The Cells tab passes the whole tissue's range and scale (the shape is the
      // selection's, the colours are the tissue's); the Expression tab passes the
      // selection's own.
      values: Float32Array;
      range: [number, number];
      stops: [number, number, number][];
      // Bin count; the default (40) when absent.
      bins?: number;
      // The range the bins span when it differs from `range` (whole-number counts use
      // bins a whole number of levels wide, which can run slightly past the maximum);
      // `range` still labels the colour bar.
      binRange?: [number, number];
      note?: string;
    }
  | { kind: 'hint'; text: string };

// The chart's title, as the other menus head their lists: a small bold line.
const ChartTitle = ({ children }: { children: string }) => (
  <Typography
    variant="caption"
    noWrap
    title={children}
    sx={{ display: 'block', fontWeight: 600, px: 0.5, mb: 0.75 }}
  >
    {children}
  </Typography>
);

const ChartNote = ({ children }: { children: string }) => (
  <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 0.75, px: 0.5 }}>
    {children}
  </Typography>
);

const BarChart = ({ chart }: { chart: LassoChart }) => {
  if (chart.kind === 'hint') {
    return (
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', px: 0.5 }}>
        {chart.text}
      </Typography>
    );
  }
  if (chart.kind === 'histogram') {
    return (
      <Box>
        <ChartTitle>{chart.title}</ChartTitle>
        <ValueHistogram
          values={chart.values}
          range={chart.binRange ?? chart.range}
          stops={chart.stops}
          bins={chart.bins}
          height={80}
        />
        <ContinuousColorBar range={chart.range} stops={chart.stops} />
        {chart.note && <ChartNote>{chart.note}</ChartNote>}
      </Box>
    );
  }
  const total = chart.bars.reduce((sum, b) => sum + b.count, 0);
  const max = chart.bars.reduce((m, b) => Math.max(m, b.count), 0);
  return (
    <Box>
      <ChartTitle>{chart.title}</ChartTitle>
      <Box>
        {chart.bars.map((bar) => {
          const share = chart.mode === 'proportion' ? total : max;
          const widthPct = share > 0 ? (bar.count / share) * 100 : 0;
          const n = `${bar.estimated ? '~' : ''}${bar.count.toLocaleString()}`;
          const detail = bar.loading
            ? '(loading…)'
            : chart.mode === 'proportion'
              ? `(${n}) (${widthPct.toFixed(1)}%)`
              : `(${n})`;
          return (
            <Box key={bar.key} sx={{ height: 22, mb: 0.25, display: 'flex', alignItems: 'center' }}>
              <ProportionBarRow
                label={bar.label}
                detail={detail}
                widthPct={widthPct}
                color={bar.color}
                dimmed={bar.loading}
              />
            </Box>
          );
        })}
      </Box>
      {chart.note && <ChartNote>{chart.note}</ChartNote>}
    </Box>
  );
};

// The selection's headline: the count, then its share of the tissue as a thin bar.
const SelectionStat = ({ count, total }: { count: number; total: number }) => {
  const share = total > 0 ? count / total : 0;
  return (
    <Box sx={{ flex: 1, minWidth: 0 }}>
      <Typography component="div" noWrap>
        <Box
          component="span"
          key={count}
          sx={{
            display: 'inline-block',
            fontSize: '1.25rem',
            fontWeight: 700,
            lineHeight: 1.2,
            fontVariantNumeric: 'tabular-nums',
            ...enter(bump, { duration: 420 }),
          }}
        >
          <AnimatedNumber value={count} />
        </Box>{' '}
        <Box component="span" sx={{ fontSize: '0.8rem', color: 'text.secondary' }}>
          {count === 1 ? 'cell' : 'cells'} selected
        </Box>
      </Typography>
      {total > 0 && count > 0 && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 0.75 }}>
          <Box
            sx={{
              flex: 1,
              height: 4,
              borderRadius: 2,
              overflow: 'hidden',
              backgroundColor: 'action.hover',
            }}
          >
            <Box
              sx={{
                height: '100%',
                width: `${Math.max(share * 100, 1)}%`,
                borderRadius: 2,
                backgroundColor: 'primary.main',
                transition: 'width 300ms',
              }}
            />
          </Box>
          <Typography
            variant="caption"
            noWrap
            sx={{ color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}
          >
            {share < 0.001 ? '<0.1' : (share * 100).toFixed(1)}% of {total.toLocaleString()}
          </Typography>
        </Box>
      )}
    </Box>
  );
};

interface LassoMenuProps {
  drawing: boolean;
  cellsReady: boolean;
  onToggleDrawing: () => void;
  computing: boolean;
  error: string | null;
  // null until a lasso has been drawn and resolved.
  selectedCount: number | null;
  totalCells: number;
  getBarcodes: () => Promise<string[]>;
  // Null until a lasso has resolved to at least one cell.
  cellChart: LassoChart | null;
  transcriptChart: LassoChart | null;
  // The Expression tab: null when transcripts are unavailable (no tab then).
  expressionChart: LassoChart | null;
  expressionGenes: string[];
  expressionGene: string | null;
  onExpressionGeneChange: (gene: string) => void;
  tab: ChartTab;
  onTabChange: (tab: ChartTab) => void;
  onClear: () => void;
  fileStem: string;
}

export type ChartTab = 'cells' | 'transcripts' | 'expression';

const TAB_ICONS: Record<ChartTab, string> = {
  cells: 'material-symbols-light:scatter-plot-outline',
  transcripts: 'material-symbols-light:genetics',
  expression: 'material-symbols-light:insert-chart-outline-rounded',
};
const TAB_LABELS: Record<ChartTab, string> = {
  cells: 'Cells',
  transcripts: 'Genes',
  expression: 'Density',
};
// What each view shows, and which layer it follows: the line under the toggle.
const TAB_DESCRIPTIONS: Record<ChartTab, string> = {
  cells: "The selected cells, broken down by the Cells layer's annotation.",
  transcripts: 'Transcripts inside the region for each gene in the Transcripts layer.',
  expression: "Where one gene's transcripts concentrate in the region, mapped on the tissue.",
};

// The selection's action buttons: quiet icons, like the other menus' list actions.
const ACTION_SX = { p: 0.5, color: 'text.secondary' } as const;
const ACTION_ICON = 20;

const SUCCESS_FEEDBACK_MS = 5000;

type Feedback = { severity: 'success' | 'error'; text: string } | null;

const safeFileName = (stem: string) => stem.replace(/[^\w.-]+/g, '_');

// Sidebar panel for the lasso tool: arm the lasso, see how many cells it caught,
// copy or download their barcodes.
const LassoMenu = ({
  drawing,
  cellsReady,
  onToggleDrawing,
  computing,
  error,
  selectedCount,
  totalCells,
  getBarcodes,
  cellChart,
  transcriptChart,
  expressionChart,
  expressionGenes,
  expressionGene,
  onExpressionGeneChange,
  tab,
  onTabChange,
  onClear,
  fileStem,
}: LassoMenuProps) => {
  // A tab whose chart is not available (no transcripts for this tissue) falls back to Cells.
  const activeTab: ChartTab =
    tab === 'expression' && expressionChart
      ? 'expression'
      : tab === 'transcripts' && transcriptChart
        ? 'transcripts'
        : 'cells';
  const activeChart =
    activeTab === 'expression' && expressionChart
      ? expressionChart
      : activeTab === 'transcripts' && transcriptChart
        ? transcriptChart
        : cellChart;
  const [busy, setBusy] = React.useState<'copy' | 'download' | null>(null);
  const [feedback, setFeedback] = React.useState<Feedback>(null);

  // Feedback describes the previous selection; drop it when the selection changes.
  React.useEffect(() => {
    setFeedback(null);
  }, [selectedCount, computing]);

  // A success message is a receipt, not something to act on: let it go. Errors
  // stay until the next action or selection. A new message restarts the timer.
  React.useEffect(() => {
    if (feedback?.severity !== 'success') return;
    const timer = window.setTimeout(() => setFeedback(null), SUCCESS_FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  const run = async (kind: 'copy' | 'download') => {
    if (busy) return;
    setBusy(kind);
    setFeedback(null);
    try {
      const barcodes = await getBarcodes();
      const n = barcodes.length.toLocaleString();
      if (kind === 'copy') {
        await navigator.clipboard.writeText(barcodes.join('\n'));
        setFeedback({ severity: 'success', text: `Copied ${n} barcodes to the clipboard.` });
      } else {
        // One barcode per row under a header, so pandas / R read it as a column.
        const blob = new Blob([`cell_id\n${barcodes.join('\n')}\n`], {
          type: 'text/csv;charset=utf-8',
        });
        saveAs(blob, `${safeFileName(fileStem)}_${barcodes.length}_cells.csv`);
        setFeedback({ severity: 'success', text: `Downloaded ${n} barcodes.` });
      }
    } catch (err) {
      setFeedback({
        severity: 'error',
        text: err instanceof Error ? err.message : 'Could not get the barcodes.',
      });
    } finally {
      setBusy(null);
    }
  };

  const hasSelection = selectedCount !== null && selectedCount > 0;
  const tabs = (['cells', 'transcripts', 'expression'] as const).filter(
    (t) =>
      t === 'cells' ||
      (t === 'transcripts' && transcriptChart) ||
      (t === 'expression' && expressionChart),
  );
  // The chart list scrolls under the controls; a hairline then separates them.
  const [listScrolled, setListScrolled] = React.useState(false);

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

        <Button
          variant={drawing ? 'contained' : 'outlined'}
          disabled={!cellsReady}
          onClick={onToggleDrawing}
          disableElevation
          startIcon={
            <Icon
              icon="material-symbols-light:lasso-select-rounded"
              width={ICON_WIDTH}
              height={ICON_HEIGHT}
            />
          }
          sx={{ borderRadius: '10px', textTransform: 'none' }}
        >
          {drawing ? 'Drawing… click to cancel' : 'Draw lasso'}
        </Button>

        {computing && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <CircularProgress size={16} />
            <Typography variant="body2">Finding cells…</Typography>
          </Box>
        )}

        {error && (
          <Alert severity="error" sx={{ py: 0 }}>
            {error}
          </Alert>
        )}

        {(selectedCount !== null || error) && (
          // The selection as one card: what was caught, and what can be done with it.
          <Box
            sx={(theme) => ({
              display: 'flex',
              alignItems: 'flex-start',
              gap: 1,
              p: 1.5,
              borderRadius: '12px',
              backgroundColor: alpha(theme.palette.text.primary, 0.04),
              boxShadow: `inset 0 0 0 1px ${alpha(theme.palette.text.primary, 0.08)}`,
            })}
          >
            {selectedCount !== null && <SelectionStat count={selectedCount} total={totalCells} />}

            <Box sx={{ display: 'flex', gap: 0.25, ml: 'auto', mt: -0.25, mr: -0.5 }}>
              {hasSelection && (
                <>
                  <Tooltip title="Copy cell barcodes to the clipboard" arrow>
                    <IconButton
                      size="small"
                      aria-label="Copy cell barcodes"
                      onClick={() => run('copy')}
                      sx={ACTION_SX}
                    >
                      {busy === 'copy' ? (
                        <CircularProgress size={ACTION_ICON} color="inherit" />
                      ) : (
                        <Icon
                          icon="material-symbols-light:content-copy-outline"
                          width={ACTION_ICON}
                          height={ACTION_ICON}
                        />
                      )}
                    </IconButton>
                  </Tooltip>
                  <Tooltip title="Download cell barcodes as a .csv" arrow>
                    <IconButton
                      size="small"
                      aria-label="Download cell barcodes"
                      onClick={() => run('download')}
                      sx={ACTION_SX}
                    >
                      {busy === 'download' ? (
                        <CircularProgress size={ACTION_ICON} color="inherit" />
                      ) : (
                        <Icon
                          icon="material-symbols-light:download"
                          width={ACTION_ICON}
                          height={ACTION_ICON}
                        />
                      )}
                    </IconButton>
                  </Tooltip>
                </>
              )}
              <Tooltip title="Clear the selection" arrow>
                <IconButton
                  size="small"
                  aria-label="Clear selection"
                  onClick={onClear}
                  sx={ACTION_SX}
                >
                  <Icon
                    icon="material-symbols-light:delete-outline"
                    width={ACTION_ICON}
                    height={ACTION_ICON}
                  />
                </IconButton>
              </Tooltip>
            </Box>
          </Box>
        )}

        {feedback && (
          <Alert severity={feedback.severity} sx={{ py: 0 }}>
            {feedback.text}
          </Alert>
        )}

        {cellChart && (
          <Box>
            {tabs.length > 1 && (
              <ToggleButtonGroup
                exclusive
                size="small"
                fullWidth
                value={activeTab}
                onChange={(_, value: ChartTab | null) => value && onTabChange(value)}
                aria-label="Selection contents"
                sx={segmentedToggleSx}
              >
                {tabs.map((t) => (
                  <ToggleButton key={t} value={t} sx={{ gap: 0.5 }}>
                    <Icon icon={TAB_ICONS[t]} width={15} height={15} />
                    {TAB_LABELS[t]}
                  </ToggleButton>
                ))}
              </ToggleButtonGroup>
            )}
            {/* A view still waiting on the other layers says what it needs instead. */}
            {(activeChart ?? cellChart).kind !== 'hint' && (
              <Typography
                variant="caption"
                sx={{ display: 'block', mt: tabs.length > 1 ? 0.75 : 0, color: 'text.secondary' }}
              >
                {TAB_DESCRIPTIONS[activeTab]}
              </Typography>
            )}
          </Box>
        )}

        {cellChart && activeTab === 'expression' && expressionGenes.length > 0 && (
          <TextField
            select
            size="small"
            label="Gene"
            fullWidth
            value={expressionGene ?? ''}
            onChange={(e) => onExpressionGeneChange(e.target.value)}
            slotProps={{
              input: {
                startAdornment: (
                  <InputAdornment position="start" sx={{ mr: 0.75, color: 'text.secondary' }}>
                    <Icon icon="material-symbols-light:genetics" width={20} height={20} />
                  </InputAdornment>
                ),
              },
            }}
            sx={annotationFieldSx}
          >
            {expressionGenes.map((gene) => (
              <MenuItem key={gene} value={gene}>
                {gene}
              </MenuItem>
            ))}
          </TextField>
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
          pt: 0.75,
          pb: 2,
        }}
      >
        {cellChart ? (
          <BarChart chart={activeChart ?? cellChart} />
        ) : selectedCount === 0 ? (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', px: 0.5 }}>
            No cells inside that region. Draw again around some cells.
          </Typography>
        ) : (
          selectedCount === null &&
          !computing &&
          !error && (
            // Before any selection: what to do, in the other menus' empty-state style.
            <Box
              sx={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                textAlign: 'center',
                py: 4,
                px: 2,
                opacity: 0.6,
              }}
            >
              <Icon icon="material-symbols-light:lasso-select-rounded" width={40} height={40} />
              <Typography variant="body2" sx={{ mt: 1 }}>
                Click Draw lasso, then drag on the tissue to select the cells in a region
              </Typography>
              <Typography variant="caption" sx={{ mt: 0.5 }}>
                Selections aren't saved in shared links
              </Typography>
            </Box>
          )
        )}
      </Box>
    </Box>
  );
};

export default React.memo(LassoMenu);
