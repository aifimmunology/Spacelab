import React from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Divider,
  IconButton,
  Tab,
  Tabs,
  Tooltip,
  Typography,
} from '@mui/material';
import { Icon } from '@iconify/react';
import { saveAs } from 'file-saver';

import ContinuousColorBar from '../components/ContinuousColorBar';
import ProportionBarRow from '../components/ProportionBarRow';
import ValueHistogram from '../components/ValueHistogram';
import { ICON_HEIGHT, ICON_WIDTH } from '../config/constants';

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
    // The selected cells' finite values, binned over the GLOBAL range and coloured
    // with the global stops: the shape is the selection's, the colours are the
    // whole tissue's.
    values: Float32Array;
    range: [number, number];
    stops: [number, number, number][];
    note?: string;
  }
  | { kind: 'hint'; text: string };

const BarChart = ({ chart }: { chart: LassoChart }) => {
  if (chart.kind === 'hint') {
    return (
      <Typography variant="body2" color="text.secondary">
        {chart.text}
      </Typography>
    );
  }
  if (chart.kind === 'histogram') {
    return (
      <Box sx={{ flexShrink: 0 }}>
        <Typography variant="subtitle2" sx={{ fontWeight: 'bold' }}>
          {chart.title}
        </Typography>
        <Divider sx={{ mb: 1 }} />
        <ValueHistogram values={chart.values} range={chart.range} stops={chart.stops} height={80} />
        <ContinuousColorBar range={chart.range} stops={chart.stops} />
        {chart.note && (
          <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 0.5 }}>
            {chart.note}
          </Typography>
        )}
      </Box>
    );
  }
  const total = chart.bars.reduce((sum, b) => sum + b.count, 0);
  const max = chart.bars.reduce((m, b) => Math.max(m, b.count), 0);
  return (
    <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <Typography variant="subtitle2" sx={{ fontWeight: 'bold', flexShrink: 0 }}>
        {chart.title}
      </Typography>
      <Divider sx={{ mb: 1, flexShrink: 0 }} />
      {/* only the bars scroll; the title above and the note below stay put */}
      <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto', pr: 1 }}>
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
      {chart.note && (
        <Typography
          variant="caption"
          color="text.secondary"
          component="p"
          sx={{ mt: 0.5, flexShrink: 0 }}
        >
          {chart.note}
        </Typography>
      )}
    </Box>
  );
};

const COMPACT_QUERY = '@container (max-width: 255px)';
const STAT_TEXT_SX = { fontSize: '0.8rem', color: 'text.secondary' } as const;

// "X cells selected of Y" on one line, sitting level with the action icons. Plain
// text: the bold number is all the emphasis it needs.
const SelectionStat = ({ count, total }: { count: number; total: number }) => (
  <Box
    title={`${count.toLocaleString()} ${count === 1 ? 'cell' : 'cells'} selected${total > 0 ? ` of ${total.toLocaleString()}` : ''
      }`}
    sx={{
      // The width available decides the wording (container query): the panel can
      // be as narrow as 330px with six-digit counts.
      containerType: 'inline-size',
      flex: 1,
      minWidth: 0,
      minHeight: 35,
      display: 'flex',
      alignItems: 'center',
    }}
  >
    <Typography component="span" noWrap sx={{ minWidth: 0 }}>
      <Box
        component="span"
        sx={{ fontSize: '1.2rem', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}
      >
        {count.toLocaleString()}
      </Box>{' '}
      <Box component="span" sx={{ ...STAT_TEXT_SX, [COMPACT_QUERY]: { display: 'none' } }}>
        {count === 1 ? 'cell' : 'cells'} selected
        {total > 0 && ` of ${total.toLocaleString()}`}
      </Box>
      <Box
        component="span"
        aria-hidden
        sx={{ ...STAT_TEXT_SX, display: 'none', [COMPACT_QUERY]: { display: 'inline' } }}
      >
        {total > 0 ? `of ${total.toLocaleString()}` : 'selected'}
      </Box>
    </Typography>
  </Box>
);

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
  onClear: () => void;
  fileStem: string;
}

type ChartTab = 'cells' | 'transcripts';

// Compact tabs: the panel is narrow, and icon + label must fit side by side.
const TAB_SX = { minHeight: 40, textTransform: 'none', gap: 0.5, px: 1 } as const;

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
  onClear,
  fileStem,
}: LassoMenuProps) => {
  const [tab, setTab] = React.useState<ChartTab>('cells');
  const activeTab: ChartTab = tab === 'transcripts' && transcriptChart ? 'transcripts' : 'cells';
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

  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        px: 1,
        flex: 1,
        // Take the sidebar's height and no more, so the chart area below is bounded
        // and scrolls its own list; the controls above never move.
        minHeight: 0,
      }}
    >
      <Typography variant="body2" color="text.secondary">
        Click "Draw lasso" below, then click, hold, and drag on the tissue to draw a region.
        Lasso selections are not sharable via link.
      </Typography>

      {!cellsReady && (
        <Alert severity="info" icon={<CircularProgress size={16} />}>
          Cell outlines are still loading.
        </Alert>
      )}

      <Button
        variant={drawing ? 'contained' : 'outlined'}
        disabled={!cellsReady}
        onClick={onToggleDrawing}
        startIcon={
          <Icon
            icon="material-symbols-light:lasso-select-rounded"
            width={ICON_WIDTH}
            height={ICON_HEIGHT}
          />
        }
      >
        {drawing ? 'Drawing… (click here to cancel)' : 'Draw lasso'}
      </Button>

      {computing && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <CircularProgress size={16} />
          <Typography variant="body2">Finding cells…</Typography>
        </Box>
      )}

      {error && <Alert severity="error">{error}</Alert>}

      {(selectedCount !== null || error) && (
        <Box sx={{ display: 'flex', alignItems: 'flex-end', gap: 1 }}>
          {selectedCount !== null && <SelectionStat count={selectedCount} total={totalCells} />}

          <Box sx={{ display: 'flex', gap: 0.5, ml: 'auto' }}>
            {hasSelection && (
              <>
                <Tooltip title="Copy cell barcodes to the clipboard">
                  <IconButton
                    size="small"
                    color="primary"
                    aria-label="Copy cell barcodes"
                    onClick={() => run('copy')}
                  >
                    {busy === 'copy' ? (
                      <CircularProgress size={ICON_WIDTH} color="inherit" />
                    ) : (
                      <Icon
                        icon="material-symbols-light:content-copy-outline"
                        width={ICON_WIDTH}
                        height={ICON_HEIGHT}
                      />
                    )}
                  </IconButton>
                </Tooltip>
                <Tooltip title="Download cell barcodes as a .csv">
                  <IconButton
                    size="small"
                    color="primary"
                    aria-label="Download cell barcodes"
                    onClick={() => run('download')}
                  >
                    {busy === 'download' ? (
                      <CircularProgress size={ICON_WIDTH} color="inherit" />
                    ) : (
                      <Icon
                        icon="material-symbols-light:download"
                        width={ICON_WIDTH}
                        height={ICON_HEIGHT}
                      />
                    )}
                  </IconButton>
                </Tooltip>
              </>
            )}
            <Tooltip title="Clear the selection">
              <IconButton size="small" aria-label="Clear selection" onClick={onClear}>
                <Icon
                  icon="material-symbols-light:delete-outline"
                  width={ICON_WIDTH}
                  height={ICON_HEIGHT}
                />
              </IconButton>
            </Tooltip>
          </Box>
        </Box>
      )}

      {selectedCount === 0 && (
        <Typography variant="body2" color="text.secondary">
          No cells inside that region. Draw again around some cells.
        </Typography>
      )}

      {feedback && <Alert severity={feedback.severity}>{feedback.text}</Alert>}

      {cellChart && (
        <Box sx={{ flex: 1, minHeight: 120, display: 'flex', flexDirection: 'column' }}>
          <Tabs
            value={activeTab}
            onChange={(_event, value: ChartTab) => setTab(value)}
            variant="fullWidth"
            aria-label="Selection contents"
            sx={{ minHeight: 40, mb: 1.5, borderBottom: 1, borderColor: 'divider', flexShrink: 0 }}
          >
            <Tab
              value="cells"
              label="Cells"
              icon={
                <Icon
                  icon="material-symbols-light:scatter-plot-outline"
                  width={ICON_WIDTH}
                  height={ICON_HEIGHT}
                />
              }
              iconPosition="start"
              sx={TAB_SX}
            />
            {transcriptChart && (
              <Tab
                value="transcripts"
                label="Transcripts"
                icon={
                  <Icon
                    icon="material-symbols-light:genetics"
                    width={ICON_WIDTH}
                    height={ICON_HEIGHT}
                  />
                }
                iconPosition="start"
                sx={TAB_SX}
              />
            )}
          </Tabs>
          <BarChart
            chart={activeTab === 'transcripts' && transcriptChart ? transcriptChart : cellChart}
          />
        </Box>
      )}
    </Box>
  );
};

export default React.memo(LassoMenu);
