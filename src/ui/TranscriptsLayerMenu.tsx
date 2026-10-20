import * as React from 'react';
import {
  Box,
  Typography,
  Slider,
  TextField,
  Tooltip,
  FormControl,
  Autocomplete,
  Checkbox,
  Alert,
  Button,
  IconButton,
  Link,
  ToggleButton,
  ToggleButtonGroup,
  FormControlLabel,
  FormLabel,
  Radio,
  RadioGroup,
  createFilterOptions,
} from '@mui/material';
import { Icon as IconifyIcon } from '@iconify/react';

import type { TranscriptsDropdownSelectionType, TranscriptsData } from '../config/types';
import CustomLoadingCircle from './Loading';
import ContinuousColorBar from '../components/ContinuousColorBar';
import { ColorSwatchPicker } from '../components/ColorSwatchPicker';

// Type to narrow past the first GENE_OPTION_LIMIT matches.
const GENE_OPTION_LIMIT = 200;
const filterGeneOptions = createFilterOptions<{ label: string; value: number }>({
  limit: GENE_OPTION_LIMIT,
});

// Setter shape returned by useTranscriptsLayer's per-dataset state hook.
type SetState<T> = (action: T | ((prev: T) => T)) => void;

// some types. TODO: move to types.ts
interface ViewTranscriptsAsToggleProps {
  setTranscriptsViewType: React.Dispatch<React.SetStateAction<string>>;
  heatmapOpacity?: number;
  setHeatmapOpacity?: React.Dispatch<React.SetStateAction<number>>;
  heatmapGridSize?: number;
  setHeatmapGridSize?: React.Dispatch<React.SetStateAction<number>>;
  transcriptPointSize?: number;
  setTranscriptPointSize?: React.Dispatch<React.SetStateAction<number>>;
  transcriptPointOpacity?: number;
  setTranscriptPointOpacity?: React.Dispatch<React.SetStateAction<number>>;
  maxPointsPerTranscript: number;
  setMaxPointsPerTranscript: React.Dispatch<React.SetStateAction<number>>;
  transcriptHeatmapCountRange: [number, number];
  transcriptsMenuAlignment: string;
  handleTranscriptsMenuTypeChange: (
    event: React.MouseEvent<HTMLElement>,
    newAlignment: string,
  ) => void;
  transcriptQualityScoreThreshold: number;
  setTranscriptQualityScoreThreshold: React.Dispatch<React.SetStateAction<number>>;
  blendedHeatmapUpperBound: number;
  handleBlendedHeatmapUpperBoundChange: (
    event: Event | React.SyntheticEvent<Element, Event>,
    value: number | number[],
  ) => void;
  pairedTranscripts: string[];
  // Points stream by viewport from a Hilbert LOD store: the max-points slider
  // is the on-screen budget across genes, and there is no Q-score filtering.
  viewportStreaming?: boolean;
}

interface TranscriptHeatmapColorBarProps {
  transcriptHeatmapCountRange: [number, number];
  transcriptsMenuAlignment: string;
  blendedHeatmapUpperBound?: number;
  handleBlendedHeatmapUpperBoundChange?: (
    event: Event | React.SyntheticEvent<Element, Event>,
    newValue: number | number[],
  ) => void;
  height?: number;
  width?: number;
  pairedTranscripts: string[];
}

// The color bar for the heatmap and an alert explaining the heatmap
const TranscriptHeatmapColorBar: React.FC<TranscriptHeatmapColorBarProps> = ({
  transcriptsMenuAlignment = 'points',
  height = 30,
  width = 175,
  pairedTranscripts = [],
}) => {
  // Sort alphabetically to perfectly match the deterministic X/Y axes in your WebGL layer
  const sortedNames = [...pairedTranscripts].sort();
  const name1 = sortedNames[0] || '';
  const name2 = sortedNames[1] || '';

  // 1D Gradient Setup
  const colorRange = [
    [68, 1, 84],
    [62, 74, 137],
    [38, 130, 142],
    [39, 176, 105],
    [224, 227, 30],
  ];

  const linearGradient = React.useMemo(() => {
    const rgbaColors = colorRange.map(([r, g, b]) => `rgba(${r}, ${g}, ${b}, 1)`);
    return `linear-gradient(to right, ${rgbaColors.join(', ')})`;
  }, []);

  // 2D Blended Gradient Setup (Mimics the bilinear interpolation)
  const blendedGradient = `
    radial-gradient(farthest-corner at 100% 100%, rgba(255, 255, 0, 1) 0%, rgba(255, 255, 255, 0) 70%),
    radial-gradient(farthest-corner at 0% 100%, rgba(0, 255, 0, 1) 0%, rgba(255, 255, 255, 0) 70%),
    radial-gradient(farthest-corner at 100% 0%, rgba(106, 0, 255, 1) 0%, rgba(255, 255, 255, 0) 70%),
    rgb(0, 0, 0)
  `;

  // The paired explanation is rendered higher up (above "Total transcripts") in
  // TranscriptsLayer, so only the non-paired heatmap notice is shown here.

  return (
    <Box>
      <Box
        sx={{ display: 'flex', alignItems: 'flex-start', mt: 2, gap: 1, flexDirection: 'column' }}
      >
        <Typography variant="body2" sx={{ whiteSpace: 'nowrap', mb: 1 }}>
          Transcript density
        </Typography>

        {transcriptsMenuAlignment === 'paired' ? (
          <>
            {/* --- 2D PAIRED BLENDED LEGEND --- */}
            <Box sx={{ display: 'flex', mt: 1, ml: 1 }}>
              {/* Y-axis container (Feature 2) */}
              <Box
                sx={{
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  mr: 1,
                  height: 120,
                  mt: 'auto',
                }}
              >
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ lineHeight: 1, fontSize: '10px' }}
                >
                  Low
                </Typography>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{
                    writingMode: 'vertical-rl',
                    textAlign: 'center',
                    flexGrow: 1,
                    transform: 'rotate(180deg)',
                  }}
                >
                  {name2} {/* <-- Dynamic Y-axis name */}
                </Typography>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ lineHeight: 1, fontSize: '10px' }}
                >
                  High
                </Typography>
              </Box>

              {/* Grid and X-axis container (Feature 1) */}
              <Box sx={{ display: 'flex', flexDirection: 'column' }}>
                {/* horizontal text (Now placed ABOVE the grid) */}
                <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5, width: 120 }}>
                  <Typography variant="caption" color="text.secondary" sx={{ fontSize: '10px' }}>
                    Low
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {name1}
                  </Typography>
                  <Typography variant="caption" color="text.secondary" sx={{ fontSize: '10px' }}>
                    High
                  </Typography>
                </Box>

                {/* The Blended Grid */}
                <Box
                  sx={{
                    width: 120,
                    height: 120,
                    borderRadius: 1,
                    background: blendedGradient,
                    backgroundBlendMode: 'screen',
                    boxShadow: 1,
                  }}
                />
              </Box>
            </Box>
          </>
        ) : (
          // --- 1D STANDARD LEGEND ---
          <Box
            sx={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              width: width + 10, // leave room for labels
            }}
          >
            <Box
              sx={{
                width,
                height,
                borderRadius: 1,
                background: linearGradient,
                boxShadow: 1,
              }}
            />
            <Box
              sx={{
                width,
                display: 'flex',
                justifyContent: 'space-between',
                mt: 0.5,
              }}
            >
              <Typography variant="caption" color="text.secondary">
                Low
              </Typography>
              <Typography variant="caption" color="text.secondary">
                High
              </Typography>
            </Box>
          </Box>
        )}
      </Box>
    </Box>
  );
};

// The main toggle component for heatmap/points
function ViewTranscriptsAsToggle({
  heatmapOpacity = 0.8,
  setHeatmapOpacity = () => {},
  heatmapGridSize = 30,
  setHeatmapGridSize = () => {},
  transcriptPointSize = 2,
  setTranscriptPointSize = () => {},
  transcriptPointOpacity = 0.75,
  setTranscriptPointOpacity = () => {},
  maxPointsPerTranscript,
  setMaxPointsPerTranscript,
  transcriptsMenuAlignment = 'points',
  transcriptQualityScoreThreshold,
  setTranscriptQualityScoreThreshold,
  blendedHeatmapUpperBound,
  handleBlendedHeatmapUpperBoundChange,
  viewportStreaming = false,
}: ViewTranscriptsAsToggleProps) {
  const handleOpacityChange = React.useCallback(
    (_event: Event, newValue: number | number[]) => {
      setHeatmapOpacity(Array.isArray(newValue) ? newValue[0] : newValue);
    },
    [setHeatmapOpacity],
  );

  const handlePointSizeChange = React.useCallback(
    (_event: Event, newValue: number | number[]) => {
      setTranscriptPointSize(Array.isArray(newValue) ? newValue[0] : newValue);
    },
    [setTranscriptPointSize],
  );

  const handlePointOpacityChange = React.useCallback(
    (_event: Event, newValue: number | number[]) => {
      setTranscriptPointOpacity(Array.isArray(newValue) ? newValue[0] : newValue);
    },
    [setTranscriptPointOpacity],
  );

  const handleMaxPointsPerTranscript = React.useCallback(
    (_event: Event, newValue: number | number[]) => {
      setMaxPointsPerTranscript(Array.isArray(newValue) ? newValue[0] : newValue);
    },
    [setMaxPointsPerTranscript],
  );

  const handleGridSizeChange = React.useCallback(
    (_event: Event | React.SyntheticEvent<Element, Event>, newValue: number | number[]) => {
      setHeatmapGridSize(Array.isArray(newValue) ? newValue[0] : newValue);
    },
    [setHeatmapGridSize],
  );

  const formatOpacityValue = React.useCallback(
    (value: number) => `${Math.round(value * 100)}%`,
    [],
  );

  const handleTranscriptQualityScoreThresholdChange = React.useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const newValue = parseFloat(event.target.value);
      setTranscriptQualityScoreThreshold(Number.isNaN(newValue) ? 0 : newValue);
    },
    [setTranscriptQualityScoreThreshold],
  );

  return (
    <Box>
      {!viewportStreaming && (
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mt: 2 }}>
          <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Q-score threshold</Typography>
          <TextField
            type="number"
            label=""
            value={transcriptQualityScoreThreshold}
            onChange={handleTranscriptQualityScoreThresholdChange}
            size="small"
            sx={{ width: 75 }}
          />
        </Box>
      )}

      {transcriptsMenuAlignment === 'points' ? (
        <>
          <Box
            // As the first row (no Q-score field above), leave room for the
            // slider's value label, which the scrolling settings panel would clip.
            sx={{ display: 'flex', alignItems: 'center', mt: 2, pt: viewportStreaming ? 2 : 0 }}
          >
            <Tooltip
              title={
                viewportStreaming
                  ? 'Points drawn in view, shared by the selected genes. Zooming in loads finer levels until this budget is reached.'
                  : 'Down sample transcripts that have more counts than this threshold for better performance'
              }
              placement="top"
              arrow
            >
              <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>
                {viewportStreaming ? 'Max points on screen' : 'Max points per gene'}
              </Typography>
            </Tooltip>
            <Slider
              value={maxPointsPerTranscript}
              onChange={handleMaxPointsPerTranscript}
              aria-label="Max points per transcript"
              valueLabelDisplay="auto"
              step={10000}
              min={10000}
              max={1000000}
              sx={{ flexGrow: 1 }}
            />
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center', mt: 2 }}>
            <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Point size</Typography>
            <Slider
              value={transcriptPointSize}
              onChange={handlePointSizeChange}
              aria-label="Transcript point size"
              valueLabelDisplay="auto"
              step={0.1}
              min={0.1}
              max={5}
              sx={{ flexGrow: 1 }}
            />
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center', mt: 2 }}>
            <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Opacity</Typography>
            <Slider
              value={transcriptPointOpacity}
              onChange={handlePointOpacityChange}
              aria-label="Transcript point opacity"
              valueLabelDisplay="auto"
              valueLabelFormat={formatOpacityValue}
              step={0.05}
              min={0.05}
              max={1}
              sx={{ flexGrow: 1 }}
            />
          </Box>
        </>
      ) : (
        <>
          <Box sx={{ display: 'flex', alignItems: 'center', mt: 2 }}>
            <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Opacity</Typography>
            <Slider
              value={heatmapOpacity}
              onChange={handleOpacityChange}
              aria-label="Heatmap opacity"
              min={0.1}
              max={1}
              step={0.1}
              valueLabelDisplay="auto"
              valueLabelFormat={formatOpacityValue}
              sx={{ flexGrow: 1 }}
            />
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center', mt: 2 }}>
            <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>
              Bin size ({transcriptsMenuAlignment === 'paired' ? 'μm' : 'pixels'})
            </Typography>
            <Slider
              value={heatmapGridSize}
              onChangeCommitted={handleGridSizeChange}
              aria-label="Heatmap bin size"
              min={10}
              max={100}
              step={5}
              valueLabelDisplay="auto"
              sx={{ flexGrow: 1 }}
            />
          </Box>

          {transcriptsMenuAlignment === 'paired' && (
            <Box sx={{ display: 'flex', alignItems: 'center', mt: 2 }}>
              <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Blend upper bound</Typography>
              <Slider
                value={blendedHeatmapUpperBound}
                onChangeCommitted={handleBlendedHeatmapUpperBoundChange}
                aria-label="Blended heatmap upper bound"
                valueLabelDisplay="auto"
                step={1}
                min={1}
                max={100}
                sx={{ flexGrow: 1 }}
              />
            </Box>
          )}
        </>
      )}
    </Box>
  );
}

interface TranscriptsLayerMenuProps {
  isAvailable: boolean;
  viewType: string;
  isCountsMode: boolean;
  isScoresMode: boolean;
  transcriptNames: string[];
  namesLoading: boolean;
  selection: TranscriptsDropdownSelectionType;
  setSelection: SetState<TranscriptsDropdownSelectionType>;
  pasteNotFound: string[];
  setPasteNotFound: React.Dispatch<React.SetStateAction<string[]>>;
  showModeHelp: boolean;
  setShowModeHelp: React.Dispatch<React.SetStateAction<boolean>>;
  menuAlignment: string;
  handleMenuChange: (event: React.MouseEvent<HTMLElement>, newAlignment: string) => void;
  dismissedAlerts: Record<string, boolean>;
  dismissAlert: (key: string) => void;
  transcriptsData: TranscriptsData | null | undefined;
  pairedTranscripts: string[];
  pairedData: Record<string, { polygons: Uint32Array; counts: Uint8Array }>;
  handlePairedTranscriptToggle: (name: string) => void;
  focusedTranscript: string | null;
  handleTranscriptClick: (name: string) => void;
  colorMap: Record<string, number[]>;
  transcriptColorOverrides: Record<string, [number, number, number]>;
  setTranscriptColorOverrides: SetState<Record<string, [number, number, number]>>;
  useZScore: boolean;
  setUseZScore: SetState<boolean>;
  geneWeights: Record<string, number>;
  setGeneWeights: SetState<Record<string, number>>;
  weightDrafts: Record<string, string>;
  setWeightDrafts: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  expressionLoading: boolean;
  expressionRange: [number, number] | null;
  scoreCalculating: boolean;
  scoreRange: [number, number] | null;
  scoreMissing: string[];
  setScoreMissing: React.Dispatch<React.SetStateAction<string[]>>;
  handleCalculateScore: () => void;
  handleResetWeights: () => void;
  showBulkWeights: boolean;
  setShowBulkWeights: React.Dispatch<React.SetStateAction<boolean>>;
  pasteWeightsText: string;
  setPasteWeightsText: React.Dispatch<React.SetStateAction<string>>;
  applyPastedWeights: (text: string) => void;
  heatmapCountRange: [number, number];
  // Genes stream by viewport (Hilbert LOD store): show whole-gene counts.
  viewportStreaming?: boolean;
}

// ---- Transcripts sidebar panel (gene picker, view-as modes, gene legend) ----
export function TranscriptsLayerMenu({
  isAvailable,
  viewType,
  isCountsMode,
  isScoresMode,
  transcriptNames,
  namesLoading,
  selection,
  setSelection,
  pasteNotFound,
  setPasteNotFound,
  showModeHelp,
  setShowModeHelp,
  menuAlignment,
  handleMenuChange,
  dismissedAlerts,
  dismissAlert,
  transcriptsData,
  pairedTranscripts,
  pairedData,
  handlePairedTranscriptToggle,
  focusedTranscript,
  handleTranscriptClick,
  colorMap,
  transcriptColorOverrides,
  setTranscriptColorOverrides,
  useZScore,
  setUseZScore,
  geneWeights,
  setGeneWeights,
  weightDrafts,
  setWeightDrafts,
  expressionLoading,
  expressionRange,
  scoreCalculating,
  scoreRange,
  scoreMissing,
  setScoreMissing,
  handleCalculateScore,
  handleResetWeights,
  showBulkWeights,
  setShowBulkWeights,
  pasteWeightsText,
  setPasteWeightsText,
  applyPastedWeights,
  heatmapCountRange,
  viewportStreaming = false,
}: TranscriptsLayerMenuProps) {
  // Panels can hold 10k+ genes: build the options once per gene list (this menu
  // re-renders on every pan/zoom frame), and cap what the dropdown renders.
  const geneOptions = React.useMemo(
    () => transcriptNames.map((name, idx) => ({ label: name, value: idx })),
    [transcriptNames],
  );
  if (!isAvailable) return null;

  const isPairedMode = viewType === 'paired';
  const pairCount = pairedTranscripts.length;
  const hasSelection = selection.length > 0;

  return (
    <Box sx={{ p: 1 }}>
      <Box sx={{ mb: 2 }}>
        <FormControl fullWidth size="small">
          <Autocomplete
            multiple
            options={geneOptions}
            filterOptions={filterGeneOptions}
            value={selection}
            onChange={(_, newValue) => setSelection(newValue)}
            getOptionLabel={(option) => option.label}
            isOptionEqualToValue={(option, value) => option.value === value.value}
            renderInput={(params) => (
              <TextField
                {...params}
                label="Genes"
                variant="outlined"
                disabled={namesLoading}
                placeholder="Select or paste genes"
                // Paste a delimited list to add every gene that matches the panel
                // at once. Handles commas / semicolons / whitespace / newlines as
                // well as Python-style quoted lists, e.g. "AIM2", "MS4A1" or
                // ['AIM2', 'MS4A1']. A single bare token with no delimiter/quote
                // falls through to normal paste-to-filter.
                onPaste={(e) => {
                  const text = e.clipboardData.getData('text');
                  if (!text || !/[\s,;'"[\]]/.test(text)) return;
                  e.preventDefault();
                  // strip surrounding quotes/brackets/parens from each token
                  const tokens = text
                    .split(/[\s,;]+/)
                    .map((t) => t.replace(/^["'[\]()]+|["'[\]()]+$/g, '').trim())
                    .filter(Boolean);
                  if (tokens.length === 0) return;
                  const byLower = new Map<string, number>();
                  transcriptNames.forEach((n, i) => {
                    byLower.set(n.toLowerCase(), i);
                  });
                  const notFound: string[] = [];
                  const seenMissing = new Set<string>();
                  setSelection((prev) => {
                    const next = [...prev];
                    const have = new Set(next.map((s) => s.value));
                    for (const tok of tokens) {
                      const idx = byLower.get(tok.toLowerCase());
                      if (idx === undefined) {
                        const key = tok.toLowerCase();
                        if (!seenMissing.has(key)) {
                          seenMissing.add(key);
                          notFound.push(tok);
                        }
                      } else if (!have.has(idx)) {
                        next.push({ label: transcriptNames[idx], value: idx });
                        have.add(idx);
                      }
                    }
                    return next;
                  });
                  setPasteNotFound(notFound);
                }}
              />
            )}
            disabled={namesLoading}
            fullWidth
            size="small"
          />
        </FormControl>

        {/* Notice listing pasted genes not in the panel; persists until closed. */}
        {pasteNotFound.length > 0 && (
          <Alert severity="warning" onClose={() => setPasteNotFound([])} sx={{ mt: 1, py: 0 }}>
            {pasteNotFound.length === 1
              ? `1 gene not in this panel: ${pasteNotFound[0]}`
              : `${pasteNotFound.length} genes not in this panel: ${pasteNotFound.join(', ')}`}
          </Alert>
        )}
      </Box>

      {!hasSelection ? (
        <Box
          sx={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            py: 4,
            opacity: 0.6,
          }}
        >
          <IconifyIcon icon="material-symbols-light:genetics" width={40} height={40} />
          <Typography variant="body2" sx={{ mt: 1 }}>
            Select or paste genes above to view transcripts
          </Typography>
        </Box>
      ) : (
        <>
          <Box sx={{ mb: 2 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', mb: 0.5 }}>
              <Typography variant="body2" color="text.secondary">
                View transcripts as:
              </Typography>
              {(viewType === 'heatmap' || isPairedMode || isCountsMode || isScoresMode) && (
                <Tooltip title={showModeHelp ? 'Hide info' : 'About this view'} arrow>
                  <IconButton
                    size="small"
                    onClick={() => setShowModeHelp((v) => !v)}
                    color={showModeHelp ? 'primary' : 'default'}
                    aria-label={showModeHelp ? 'Hide info about this view' : 'About this view'}
                    aria-pressed={showModeHelp}
                    sx={{ ml: 0.5, p: 0.25 }}
                  >
                    <IconifyIcon
                      icon="material-symbols-light:info-outline"
                      width={16}
                      height={16}
                    />
                  </IconButton>
                </Tooltip>
              )}
            </Box>
            <ToggleButtonGroup
              color="primary"
              value={menuAlignment}
              exclusive
              onChange={handleMenuChange}
              aria-label="View transcripts as"
              size="small"
              fullWidth
              sx={{
                '& .MuiToggleButton-root': {
                  fontSize: '0.7rem',
                  textTransform: 'none',
                  py: 0.5,
                  flex: 1,
                },
              }}
            >
              <ToggleButton value="points">Points</ToggleButton>
              <ToggleButton value="heatmap">Heatmap</ToggleButton>
              <ToggleButton value="paired">Paired</ToggleButton>
              <ToggleButton value="counts">Counts</ToggleButton>
              <ToggleButton value="scores">Scores</ToggleButton>
            </ToggleButtonGroup>
          </Box>

          {/* Mode-specific help notice, revealed by the info button above. */}
          {showModeHelp &&
            (isPairedMode || viewType === 'heatmap' || isCountsMode || isScoresMode) && (
              <Alert severity="info" onClose={() => setShowModeHelp(false)} sx={{ mb: 1, py: 0 }}>
                {isPairedMode
                  ? 'The paired heatmap bins and normalizes counts for each gene to show overlaping regions of high expression. Increasing the bin size or decreasing the upper bound in the settings may help visualize weaker signals.'
                  : viewType === 'heatmap'
                    ? 'The heatmap aggregates counts in real-time to show local transcript density based on the current view.'
                    : isScoresMode
                      ? "Cell polygons are colored by a per-cell gene score: the weighted mean of the selected genes' expression (or Z scores). Adjust each gene's weight below, then click Calculate."
                      : "Cell polygons are colored by the selected gene's per-cell expression. Adjust opacity / outline / resolution in the Cells layer settings."}
              </Alert>
            )}
          {/* Paired selection status stays visible (it's live feedback, not help). */}
          {isPairedMode && !dismissedAlerts.paired && (
            <Alert
              severity={pairCount === 2 ? 'success' : 'warning'}
              onClose={() => dismissAlert('paired')}
              sx={{ mb: 1, py: 0, alignItems: 'center' }}
            >
              {pairCount === 2 ? '2 genes selected.' : 'Select 2 genes to view paired heatmap.'}
            </Alert>
          )}

          <Box sx={{ display: 'flex', alignItems: 'center', mt: 0 }}>
            <Typography variant="body2" sx={{ fontWeight: 'bold' }}>
              Total transcripts:{' '}
              {selection
                .reduce((sum, sel) => {
                  const info = transcriptsData?.[sel.label];
                  if (!info) return sum;
                  // Viewport-streamed genes report the whole gene, not what's drawn.
                  if (viewportStreaming) return sum + info.nTotalTranscripts;
                  return sum + info.transcriptPositions.length / 2;
                }, 0)
                .toLocaleString()}
            </Typography>
          </Box>

          {isScoresMode && (
            <Box
              sx={{
                mt: 1,
                mb: 1.5,
                p: 1,
                border: '1px solid',
                borderColor: 'divider',
                borderRadius: 1,
              }}
            >
              <FormControl>
                <FormLabel sx={{ fontSize: '0.8rem', mb: 0.25 }}>Score genes as</FormLabel>
                <RadioGroup
                  value={useZScore ? 'zscore' : 'expression'}
                  onChange={(e) => setUseZScore(e.target.value === 'zscore')}
                >
                  <FormControlLabel
                    value="expression"
                    control={<Radio size="small" sx={{ py: 0.25 }} />}
                    label={
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                        <Typography variant="body2">Weighted mean of expression</Typography>
                        <Tooltip
                          arrow
                          title="Each cell's score is the weighted mean of the selected genes' expression. Weights default to 1.0 (a simple average); adjust them per gene below."
                        >
                          <Box sx={{ display: 'flex', color: 'text.secondary' }}>
                            <IconifyIcon
                              icon="material-symbols-light:info-outline"
                              width={16}
                              height={16}
                            />
                          </Box>
                        </Tooltip>
                      </Box>
                    }
                  />
                  <FormControlLabel
                    value="zscore"
                    control={<Radio size="small" sx={{ py: 0.25 }} />}
                    label={
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                        <Typography variant="body2">Weighted mean of Z scores</Typography>
                        <Tooltip
                          arrow
                          title="Each gene is first standardized across all cells (subtract its mean, divide by its standard deviation), then the weighted mean is taken. This lets genes on different expression scales contribute comparably. Weights default to 1.0; adjust them per gene below."
                        >
                          <Box sx={{ display: 'flex', color: 'text.secondary' }}>
                            <IconifyIcon
                              icon="material-symbols-light:info-outline"
                              width={16}
                              height={16}
                            />
                          </Box>
                        </Tooltip>
                      </Box>
                    }
                  />
                </RadioGroup>
              </FormControl>
            </Box>
          )}

          <Box sx={{ mb: 2 }}>
            {selection.map((selected) => {
              const name = selected.label;
              const info = transcriptsData?.[name];

              // Check pairedData loading state
              const isPolygonLoading =
                isPairedMode && pairedTranscripts.includes(name) && !pairedData[name];
              const isPointLoading = !isPairedMode && !info;
              const isLoading = isPolygonLoading || isPointLoading;

              const color = transcriptColorOverrides[name] || colorMap[name] || [128, 128, 128];

              const isHeatmapMode = viewType === 'heatmap';
              // Heatmap and counts are both single-gene "focused" modes — they
              // share the focus highlight / click-to-show legend behavior.
              const isSingleGeneMode = isHeatmapMode || isCountsMode;
              const isFocused = focusedTranscript === name;

              const isSelectedInPair = pairedTranscripts.includes(name);
              const isPairDisabled = isPairedMode && pairCount >= 2 && !isSelectedInPair;

              let isGreyedOut = false;
              if (isSingleGeneMode) {
                isGreyedOut = !isFocused;
              } else if (isPairedMode) {
                isGreyedOut = isPairDisabled;
              }

              const countsInfoText = !info
                ? name
                : info.isDownsampled
                  ? `${name} (${info.nDownsampledTranscripts.toLocaleString()} / ${info.nTotalTranscripts.toLocaleString()})`
                  : `${name} (${info.nTotalTranscripts.toLocaleString()})`;

              return (
                <Box
                  key={name}
                  onClick={() => !isPairDisabled && handleTranscriptClick(name)}
                  sx={{
                    display: 'flex',
                    alignItems: 'center',
                    // Scores mode shows a labelled "Weight" input that is taller
                    // than a plain row, so give those rows more breathing room to
                    // avoid vertical overlap; keep other modes compact.
                    mb: isScoresMode ? 1.5 : 0.25,
                    cursor: isScoresMode ? 'default' : isPairDisabled ? 'not-allowed' : 'pointer',
                    p: '0px 8px',
                    borderRadius: '4px',
                    backgroundColor:
                      isFocused && isSingleGeneMode ? 'rgba(144, 202, 249, 0.1)' : 'transparent',
                    '&:hover': {
                      backgroundColor:
                        isPairDisabled || isScoresMode ? 'transparent' : 'action.hover',
                    },
                  }}
                >
                  {/* --- CHANGED: The Interactive Picker --- */}
                  {/* I kept a wrapper Box to preserve your specific blue border focus logic from the original design */}
                  <Box
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      border:
                        isFocused && isSingleGeneMode
                          ? '2px solid #90caf9'
                          : '2px solid transparent',
                      borderRadius: '12px',
                      pl: '2px', // slight padding to balance the border
                    }}
                  >
                    <ColorSwatchPicker
                      color={color}
                      disabled={isGreyedOut}
                      onColorChange={(newRgb) => {
                        setTranscriptColorOverrides((prev) => ({
                          ...prev,
                          [name]: newRgb,
                        }));
                      }}
                    />
                  </Box>

                  <Typography
                    variant="body2"
                    sx={{
                      color: isGreyedOut ? 'text.disabled' : 'text.primary',
                      opacity: isGreyedOut ? 0.5 : 1,
                      fontWeight: isFocused && isSingleGeneMode ? 600 : 400,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 0.5,
                      flexGrow: 1,
                      fontSize: '0.75rem',
                      lineHeight: 1.2,
                    }}
                  >
                    {isLoading ? (
                      <Box sx={{ display: 'flex', alignItems: 'center' }}>
                        {name} (<CustomLoadingCircle size={12} text="Loading..." />)
                      </Box>
                    ) : (
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, width: '100%' }}>
                        <span>{countsInfoText}</span>

                        {info?.isDownsampled && (
                          <Tooltip
                            title="Downsampled for performance. Click to view heatmap."
                            arrow
                            placement="right"
                          >
                            <IconifyIcon
                              icon="material-symbols-light:info-outline-rounded"
                              width={20}
                              height={20}
                              style={{ color: isGreyedOut ? '#ccc' : '#90caf9' }}
                            />
                          </Tooltip>
                        )}

                        {isSingleGeneMode && isFocused && (
                          <Typography
                            component="span"
                            sx={{
                              fontStyle: 'italic',
                              color: '#90caf9',
                              fontSize: '0.75rem',
                              ml: 0.5,
                            }}
                          >
                            {isCountsMode ? '— Expression view' : '— Heatmap view'}
                          </Typography>
                        )}

                        {isPairedMode && (
                          <Checkbox
                            size="small"
                            checked={isSelectedInPair}
                            disabled={isPairDisabled}
                            onClick={(e) => e.stopPropagation()}
                            onChange={() => handlePairedTranscriptToggle(name)}
                            sx={{ ml: 'auto', p: 0 }}
                          />
                        )}

                        {isScoresMode && (
                          <TextField
                            type="number"
                            size="small"
                            label="Weight"
                            value={weightDrafts[name] ?? String(geneWeights[name] ?? 1)}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => {
                              const raw = e.target.value;
                              setWeightDrafts((prev) => ({ ...prev, [name]: raw }));
                              const v = parseFloat(raw);
                              // commit only a valid number; leave geneWeights as-is while empty
                              if (raw !== '' && Number.isFinite(v)) {
                                setGeneWeights((prev) => ({ ...prev, [name]: v }));
                              }
                            }}
                            onBlur={() => {
                              setWeightDrafts((prev) => {
                                const next = { ...prev };
                                delete next[name];
                                return next;
                              });
                            }}
                            slotProps={{ htmlInput: { step: 0.1 } }}
                            sx={{ ml: 'auto', width: 90, '& input': { py: 0.5 } }}
                          />
                        )}
                      </Box>
                    )}
                  </Typography>
                </Box>
              );
            })}
          </Box>

          {/* Legend + alert (settings live in the separate settings panel) */}
          {isCountsMode ? (
            <Box sx={{ mt: 2 }}>
              <Typography variant="body2" sx={{ mb: 1 }}>
                {focusedTranscript
                  ? `${focusedTranscript} expression`
                  : 'Select a gene to color cells by expression'}
              </Typography>
              {expressionLoading ? (
                <CustomLoadingCircle size={20} text="Loading expression..." />
              ) : expressionRange ? (
                <Box sx={{ maxWidth: 260 }}>
                  <ContinuousColorBar range={expressionRange} />
                </Box>
              ) : focusedTranscript && !dismissedAlerts.countsNoExpr ? (
                <Alert severity="info" onClose={() => dismissAlert('countsNoExpr')}>
                  No per-cell gene expression found for this data set. Consider using the heat map.
                </Alert>
              ) : null}
            </Box>
          ) : isScoresMode ? (
            <Box sx={{ mt: 2 }}>
              {selection.length < 2 ? (
                !dismissedAlerts.scoresSelect && (
                  <Alert severity="info" onClose={() => dismissAlert('scoresSelect')}>
                    Select 2+ genes to compute a per-cell gene score.
                  </Alert>
                )
              ) : (
                <>
                  <Box
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                    }}
                  >
                    <Button
                      variant="contained"
                      size="small"
                      disabled={scoreCalculating}
                      onClick={handleCalculateScore}
                    >
                      {scoreCalculating ? 'Calculating gene scores…' : 'Calculate gene scores'}
                    </Button>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                      <Link
                        component="button"
                        variant="caption"
                        onClick={() => setShowBulkWeights((v) => !v)}
                      >
                        {showBulkWeights ? 'Hide bulk edit' : 'Bulk edit'}
                      </Link>
                      <Link component="button" variant="caption" onClick={handleResetWeights}>
                        Reset
                      </Link>
                    </Box>
                  </Box>
                  {showBulkWeights && (
                    <Box sx={{ display: 'flex', alignItems: 'center', mt: 1 }}>
                      <TextField
                        size="small"
                        placeholder="0.5, GeneA:0.5, GeneB=0.7"
                        fullWidth
                        value={pasteWeightsText}
                        onChange={(e) => setPasteWeightsText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            applyPastedWeights(pasteWeightsText);
                            setPasteWeightsText('');
                          }
                        }}
                        slotProps={{
                          htmlInput: { style: { fontSize: '0.75rem', padding: '4px 8px' } },
                        }}
                      />
                      <Button
                        variant="contained"
                        size="small"
                        onClick={() => {
                          applyPastedWeights(pasteWeightsText);
                          setPasteWeightsText('');
                        }}
                        disabled={!pasteWeightsText.trim()}
                        sx={{ ml: 1, whiteSpace: 'nowrap' }}
                      >
                        Apply
                      </Button>
                    </Box>
                  )}
                  {scoreCalculating ? (
                    <Box sx={{ mt: 1 }}>
                      <CustomLoadingCircle size={20} text="Computing scores..." />
                    </Box>
                  ) : scoreRange ? (
                    <Box sx={{ mt: 1, maxWidth: 260 }}>
                      <Typography variant="body2" sx={{ mb: 1 }}>
                        Gene score
                      </Typography>
                      <ContinuousColorBar range={scoreRange} />
                    </Box>
                  ) : null}
                  {scoreMissing.length > 0 && (
                    <Alert severity="warning" sx={{ mt: 1 }} onClose={() => setScoreMissing([])}>
                      Not in the per-cell expression matrix (excluded from the score):{' '}
                      {scoreMissing.join(', ')}
                    </Alert>
                  )}
                </>
              )}
            </Box>
          ) : (
            menuAlignment !== 'points' && (
              <TranscriptHeatmapColorBar
                transcriptHeatmapCountRange={heatmapCountRange}
                transcriptsMenuAlignment={menuAlignment}
                pairedTranscripts={pairedTranscripts}
              />
            )
          )}
        </>
      )}
    </Box>
  );
}

interface TranscriptsLayerSettingsProps {
  isAvailable: boolean;
  isCountsMode: boolean;
  isScoresMode: boolean;
  dismissedAlerts: Record<string, boolean>;
  dismissAlert: (key: string) => void;
  setViewType: SetState<string>;
  heatmapOpacity: number;
  setHeatmapOpacity: SetState<number>;
  heatmapGridSize: number;
  setHeatmapGridSize: SetState<number>;
  pointSize: number;
  setPointSize: SetState<number>;
  pointOpacity: number;
  setPointOpacity: SetState<number>;
  maxPoints: number;
  setMaxPoints: SetState<number>;
  heatmapCountRange: [number, number];
  menuAlignment: string;
  handleMenuChange: (event: React.MouseEvent<HTMLElement>, newAlignment: string) => void;
  qScoreThreshold: number;
  setQScoreThreshold: SetState<number>;
  blendedHeatmapUpperBound: number;
  handleBlendedHeatmapUpperBoundChange: (
    event: Event | React.SyntheticEvent<Element, Event>,
    value: number | number[],
  ) => void;
  pairedTranscripts: string[];
  viewportStreaming?: boolean;
}

// Settings (sliders + button groups) rendered in the separate settings panel.
export function TranscriptsLayerSettings({
  isAvailable,
  isCountsMode,
  isScoresMode,
  dismissedAlerts,
  dismissAlert,
  setViewType,
  heatmapOpacity,
  setHeatmapOpacity,
  heatmapGridSize,
  setHeatmapGridSize,
  pointSize,
  setPointSize,
  pointOpacity,
  setPointOpacity,
  maxPoints,
  setMaxPoints,
  heatmapCountRange,
  menuAlignment,
  handleMenuChange,
  qScoreThreshold,
  setQScoreThreshold,
  blendedHeatmapUpperBound,
  handleBlendedHeatmapUpperBoundChange,
  pairedTranscripts,
  viewportStreaming,
}: TranscriptsLayerSettingsProps) {
  // Shown with no gene selected too, so the budget/size can be set up front.
  if (!isAvailable) return null;
  // Counts mode has no transcript-specific settings — the relevant controls
  // (polygon opacity / outline / resolution) live in the Cells layer settings.
  if (isCountsMode || isScoresMode) {
    if (dismissedAlerts.settingsInfo) return null;
    return (
      <Box sx={{ p: 1 }}>
        <Alert severity="info" onClose={() => dismissAlert('settingsInfo')}>
          {isScoresMode ? 'Scores' : 'Counts'} mode colors the cell polygons by expression. Adjust
          opacity, outline, and resolution in the Cells layer settings.
        </Alert>
      </Box>
    );
  }
  return (
    <Box sx={{ p: 1 }}>
      <ViewTranscriptsAsToggle
        setTranscriptsViewType={setViewType}
        heatmapOpacity={heatmapOpacity}
        setHeatmapOpacity={setHeatmapOpacity}
        heatmapGridSize={heatmapGridSize}
        setHeatmapGridSize={setHeatmapGridSize}
        transcriptPointSize={pointSize}
        setTranscriptPointSize={setPointSize}
        transcriptPointOpacity={pointOpacity}
        setTranscriptPointOpacity={setPointOpacity}
        maxPointsPerTranscript={maxPoints}
        setMaxPointsPerTranscript={setMaxPoints}
        transcriptHeatmapCountRange={heatmapCountRange}
        transcriptsMenuAlignment={menuAlignment}
        handleTranscriptsMenuTypeChange={handleMenuChange}
        transcriptQualityScoreThreshold={qScoreThreshold}
        setTranscriptQualityScoreThreshold={setQScoreThreshold}
        blendedHeatmapUpperBound={blendedHeatmapUpperBound}
        handleBlendedHeatmapUpperBoundChange={handleBlendedHeatmapUpperBoundChange}
        pairedTranscripts={pairedTranscripts}
        viewportStreaming={viewportStreaming}
      />
    </Box>
  );
}
