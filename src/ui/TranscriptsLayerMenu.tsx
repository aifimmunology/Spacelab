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
import { alpha } from '@mui/material/styles';
import { Icon as IconifyIcon } from '@iconify/react';

import {
  annotationFieldSx,
  annotationPopupSlotProps,
  dropdownInputSlotProps,
} from './dropdownStyle';

import type { TranscriptsDropdownSelectionType, TranscriptsData } from '../config/types';
import CustomLoadingCircle from './Loading';
import ContinuousColorBar from '../components/ContinuousColorBar';
import { ColorSwatchPicker } from '../components/ColorSwatchPicker';
import { enter, slideInLeft, stagger } from './motion';
import { TOUCH } from './touch';
import { GeneGroups } from './GeneGroups';
import { type GeneGroup, resolveGeneGroups } from '../utils/geneGroups';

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
  proportionalDensity?: boolean;
  setProportionalDensity?: React.Dispatch<React.SetStateAction<boolean>>;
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

interface PairedColorBarProps {
  pairedTranscripts: string[];
}

// The 2D legend for the paired view: two genes' expression blended on one grid.
const PairedColorBar: React.FC<PairedColorBarProps> = ({ pairedTranscripts = [] }) => {
  // Sort alphabetically to perfectly match the deterministic X/Y axes in your WebGL layer
  const sortedNames = [...pairedTranscripts].sort();
  const name1 = sortedNames[0] || '';
  const name2 = sortedNames[1] || '';

  // 2D Blended Gradient Setup (Mimics the bilinear interpolation)
  const blendedGradient = `
    radial-gradient(farthest-corner at 100% 100%, rgba(255, 255, 0, 1) 0%, rgba(255, 255, 255, 0) 70%),
    radial-gradient(farthest-corner at 0% 100%, rgba(0, 255, 0, 1) 0%, rgba(255, 255, 255, 0) 70%),
    radial-gradient(farthest-corner at 100% 0%, rgba(106, 0, 255, 1) 0%, rgba(255, 255, 255, 0) 70%),
    rgb(0, 0, 0)
  `;

  const SIZE = 80;
  const tick = { fontSize: '9px', lineHeight: 1, color: 'text.secondary' } as const;
  const axisName = { fontSize: '10px', lineHeight: 1.2, fontWeight: 600 } as const;

  // The x gene runs low to high left to right, the y gene low to high top to bottom.
  return (
    <Box>
      <Typography variant="caption" sx={{ display: 'block', fontWeight: 600, mb: 0.75 }}>
        Transcript density
      </Typography>
      <Box sx={{ display: 'flex', gap: 0.5 }}>
        <Box
          sx={{
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            alignItems: 'center',
            height: SIZE,
            mt: '14px', // clears the x-axis row above the square
          }}
        >
          <Typography variant="caption" sx={tick}>
            Low
          </Typography>
          <Typography
            variant="caption"
            noWrap
            sx={{
              ...axisName,
              writingMode: 'vertical-rl',
              transform: 'rotate(180deg)',
              maxHeight: SIZE - 36,
            }}
          >
            {name2}
          </Typography>
          <Typography variant="caption" sx={tick}>
            High
          </Typography>
        </Box>
        <Box sx={{ width: SIZE }}>
          <Box
            sx={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'baseline',
              gap: 0.5,
              height: 14,
            }}
          >
            <Typography variant="caption" sx={tick}>
              Low
            </Typography>
            <Typography variant="caption" noWrap sx={{ ...axisName, minWidth: 0 }}>
              {name1}
            </Typography>
            <Typography variant="caption" sx={tick}>
              High
            </Typography>
          </Box>
          <Box
            sx={{
              width: SIZE,
              height: SIZE,
              borderRadius: 1,
              background: blendedGradient,
              backgroundBlendMode: 'screen',
              boxShadow: 1,
            }}
          />
        </Box>
      </Box>
    </Box>
  );
};

interface TranscriptsLegendProps {
  viewType: string;
  pairedTranscripts: string[];
  focusedTranscript: string | null;
  expressionLoading: boolean;
  expressionRange: [number, number] | null;
  scoreCalculating: boolean;
  scoreRange: [number, number] | null;
}

// The color legend of the paired, Expression and Gene scores views. It floats over the
// tissue (below the minimap) rather than sitting in the menu; null when there is none.
export function TranscriptsLegend({
  viewType,
  pairedTranscripts,
  focusedTranscript,
  expressionLoading,
  expressionRange,
  scoreCalculating,
  scoreRange,
}: TranscriptsLegendProps) {
  if (viewType === 'paired') {
    return pairedTranscripts.length === 2 ? (
      <PairedColorBar pairedTranscripts={pairedTranscripts} />
    ) : null;
  }
  if (viewType === 'counts') {
    if (!focusedTranscript) return null;
    return expressionLoading ? (
      <CustomLoadingCircle size={20} text="Loading expression..." />
    ) : expressionRange ? (
      <Box sx={{ maxWidth: 112 }}>
        <Typography variant="caption" noWrap sx={{ display: 'block', fontWeight: 600 }}>
          {focusedTranscript}
        </Typography>
        <ContinuousColorBar range={expressionRange} orientation="vertical" height={88} />
      </Box>
    ) : null;
  }
  if (viewType === 'scores') {
    return scoreCalculating ? (
      <CustomLoadingCircle size={20} text="Computing scores..." />
    ) : scoreRange ? (
      <Box>
        <Typography variant="caption" sx={{ display: 'block', fontWeight: 600 }}>
          Gene score
        </Typography>
        <ContinuousColorBar range={scoreRange} orientation="vertical" height={88} />
      </Box>
    ) : null;
  }
  return null;
}

// Point and paired-view settings
function ViewTranscriptsAsToggle({
  heatmapOpacity = 0.8,
  setHeatmapOpacity = () => { },
  heatmapGridSize = 30,
  setHeatmapGridSize = () => { },
  transcriptPointSize = 2,
  setTranscriptPointSize = () => { },
  transcriptPointOpacity = 0.75,
  setTranscriptPointOpacity = () => { },
  maxPointsPerTranscript,
  setMaxPointsPerTranscript,
  proportionalDensity = false,
  setProportionalDensity = () => { },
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
            sx={[annotationFieldSx, { width: 75 }]}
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
                {viewportStreaming ? 'Point budget' : 'Max points per gene'}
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
          {viewportStreaming && (
            <FormControlLabel
              sx={{ mt: 1, mr: 0 }}
              control={
                <Checkbox
                  size="small"
                  checked={proportionalDensity}
                  onChange={(e) => setProportionalDensity(e.target.checked)}
                />
              }
              label={
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  <Typography variant="body2">Scale density by abundance</Typography>
                  <Tooltip
                    arrow
                    title="Only affects coarser views when total transcripts exceed Point budget. Off: each gene gets an equal share of the on-screen point budget, so rare genes remain visible in coarse views. Max zoom depth still shows all transcripts for the current view. On: each gene draws the same fraction of its transcripts, so a gene with 10X the transcripts looks 10X as dense, and rare genes can become sparse when zoomed out."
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
          )}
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
              aria-label="Paired opacity"
              min={0.1}
              max={1}
              step={0.1}
              valueLabelDisplay="auto"
              valueLabelFormat={formatOpacityValue}
              sx={{ flexGrow: 1 }}
            />
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center', mt: 2 }}>
            <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Bin size (μm)</Typography>
            <Slider
              value={heatmapGridSize}
              onChangeCommitted={handleGridSizeChange}
              aria-label="Paired bin size"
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
                aria-label="Paired blend upper bound"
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
  geneGroups: GeneGroup[];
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
  isolatedTranscript: string | null;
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
  scoreMissing: string[];
  setScoreMissing: React.Dispatch<React.SetStateAction<string[]>>;
  handleCalculateScore: () => void;
  handleResetWeights: () => void;
  showBulkWeights: boolean;
  setShowBulkWeights: React.Dispatch<React.SetStateAction<boolean>>;
  pasteWeightsText: string;
  setPasteWeightsText: React.Dispatch<React.SetStateAction<string>>;
  applyPastedWeights: (text: string) => void;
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
  geneGroups,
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
  isolatedTranscript,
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
  scoreMissing,
  setScoreMissing,
  handleCalculateScore,
  handleResetWeights,
  showBulkWeights,
  setShowBulkWeights,
  pasteWeightsText,
  setPasteWeightsText,
  applyPastedWeights,
  viewportStreaming = false,
}: TranscriptsLayerMenuProps) {
  // Panels can hold 10k+ genes: build the options once per gene list (this menu
  // re-renders on every pan/zoom frame), and cap what the dropdown renders.
  const geneOptions = React.useMemo(
    () => transcriptNames.map((name, idx) => ({ label: name, value: idx })),
    [transcriptNames],
  );
  // Genes already added are listed below the field, so the dropdown only offers the rest.
  const addableGenes = React.useMemo(() => {
    const added = new Set(selection.map((g) => g.value));
    return geneOptions.filter((g) => !added.has(g.value));
  }, [geneOptions, selection]);
  const [geneInput, setGeneInput] = React.useState('');
  const resolvedGroups = React.useMemo(
    () => resolveGeneGroups(geneGroups, transcriptNames),
    [geneGroups, transcriptNames],
  );
  // The selected genes listed group by group (a gene in several groups sits under the first),
  // each run of genes headed by its group; genes in no group come last.
  const groupedSelection = React.useMemo(() => {
    if (resolvedGroups.length === 0) return null;
    const groupOf = new Map<number, number>();
    resolvedGroups.forEach((g, gi) => {
      for (const gene of g.genes) if (!groupOf.has(gene.value)) groupOf.set(gene.value, gi);
    });
    const ungrouped = resolvedGroups.length;
    const order = (g: { value: number }) => groupOf.get(g.value) ?? ungrouped;
    const sorted = selection
      .map((g, i) => ({ g, i }))
      .sort((a, b) => order(a.g) - order(b.g) || a.i - b.i);
    return {
      selection: sorted.map((x) => x.g),
      headers: new Map(
        sorted.flatMap(({ g }, k) =>
          k === 0 || order(sorted[k - 1].g) !== order(g)
            ? [[g.value, resolvedGroups[order(g)]?.name ?? 'Other genes'] as const]
            : [],
        ),
      ),
    };
  }, [resolvedGroups, selection]);
  // Transcripts per selected gene (once loaded), and their sum, for the total and the bars.
  const { geneCounts, totalTranscripts } = React.useMemo(() => {
    const counts: Record<string, number> = {};
    let total = 0;
    for (const sel of selection) {
      const info = transcriptsData?.[sel.label];
      if (!info) continue;
      // Viewport-streamed genes report the whole gene, not what's drawn.
      const n = viewportStreaming ? info.nTotalTranscripts : info.transcriptPositions.length / 2;
      counts[sel.label] = n;
      total += n;
    }
    return { geneCounts: counts, totalTranscripts: total };
  }, [selection, transcriptsData, viewportStreaming]);
  if (!isAvailable) return null;

  const isPairedMode = viewType === 'paired';
  const pairCount = pairedTranscripts.length;
  const hasSelection = selection.length > 0;

  return (
    <Box sx={{ p: 1 }}>
      <Box sx={{ mb: 2 }}>
        <FormControl fullWidth size="small">
          <Autocomplete
            // Picking a gene adds it to the list below; the field never holds a selection.
            options={addableGenes}
            filterOptions={filterGeneOptions}
            value={null}
            inputValue={geneInput}
            onInputChange={(_, text, reason) => setGeneInput(reason === 'reset' ? '' : text)}
            onChange={(_, picked) => {
              if (!picked) return;
              // MUI only resets the text when it differs from the pick's name.
              setGeneInput('');
              setSelection((prev) =>
                prev.some((g) => g.value === picked.value) ? prev : [...prev, picked],
              );
            }}
            getOptionLabel={(option) => option.label}
            isOptionEqualToValue={(option, value) => option.value === value.value}
            renderInput={(params) => (
              <TextField
                {...params}
                label="Genes"
                variant="outlined"
                disabled={namesLoading}
                slotProps={dropdownInputSlotProps(params, 'material-symbols-light:genetics')}
                placeholder="Search or paste genes to add"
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
            sx={annotationFieldSx}
            slotProps={annotationPopupSlotProps}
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

      {hasSelection && (
        <>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mb: 1.5 }}>
            <Typography
              variant="caption"
              sx={{ flexShrink: 0, color: 'text.secondary', fontWeight: 600 }}
            >
              View as
            </Typography>
            <ToggleButtonGroup
              exclusive
              value={menuAlignment}
              onChange={handleMenuChange}
              aria-label="View genes as"
              size="small"
              sx={{
                flexGrow: 1,
                p: '3px',
                gap: '2px',
                borderRadius: '10px',
                backgroundColor: 'action.hover',
                '& .MuiToggleButtonGroup-grouped': {
                  border: 0,
                  borderRadius: '8px !important',
                  flex: 1,
                  py: 0.375,
                  px: 0.5,
                  fontSize: '0.7rem',
                  lineHeight: 1.25,
                  whiteSpace: 'nowrap',
                  minWidth: 0,
                  textTransform: 'none',
                  color: 'text.secondary',
                  transition: 'background-color 150ms, color 150ms, box-shadow 150ms',
                },
                '& .MuiToggleButtonGroup-grouped.Mui-selected': {
                  color: 'text.primary',
                  fontWeight: 600,
                  backgroundColor: 'background.paper',
                  boxShadow: 1,
                  '&:hover': { backgroundColor: 'background.paper' },
                },
              }}
            >
              <ToggleButton value="points" aria-label="Transcript points">
                Points
              </ToggleButton>
              <ToggleButton value="paired" aria-label="Paired heatmap">
                Paired
              </ToggleButton>
              <ToggleButton value="counts" aria-label="Expression">
                Expression
              </ToggleButton>
              <ToggleButton value="scores" aria-label="Gene scores">
                Scores
              </ToggleButton>
            </ToggleButtonGroup>
            {(isPairedMode || isCountsMode || isScoresMode) && (
              <Tooltip title={showModeHelp ? 'Hide info' : 'About this view'} arrow>
                <IconButton
                  size="small"
                  onClick={() => setShowModeHelp((v) => !v)}
                  color={showModeHelp ? 'primary' : 'default'}
                  aria-label={showModeHelp ? 'Hide info about this view' : 'About this view'}
                  aria-pressed={showModeHelp}
                  sx={{ p: 0.25 }}
                >
                  <IconifyIcon icon="material-symbols-light:info-outline" width={18} height={18} />
                </IconButton>
              </Tooltip>
            )}
          </Box>

          {/* Mode-specific help notice, revealed by the info button above. */}
          {showModeHelp && (isPairedMode || isCountsMode || isScoresMode) && (
            <Alert severity="info" onClose={() => setShowModeHelp(false)} sx={{ mb: 1, py: 0 }}>
              {isPairedMode
                ? 'The paired view bins and normalizes counts for each gene to show overlapping regions of high expression. Increasing the bin size or decreasing the upper bound in the settings may help visualize weaker signals.'
                : isScoresMode
                  ? "Cell polygons are colored by a per-cell gene score: the weighted mean of the selected genes' expression (or Z scores). Adjust each gene's weight below, then click Calculate."
                  : "Cell polygons are colored by the selected gene's per-cell expression. Adjust opacity / outline / resolution in the Cells layer settings."}
            </Alert>
          )}
        </>
      )}

      {resolvedGroups.length > 0 && (
        <GeneGroups groups={resolvedGroups} selection={selection} setSelection={setSelection} />
      )}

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
          {/* Paired selection status stays visible (it's live feedback, not help). */}
          {isPairedMode && !dismissedAlerts.paired && (
            <Alert
              severity={pairCount === 2 ? 'success' : 'warning'}
              onClose={() => dismissAlert('paired')}
              sx={{ mb: 1, py: 0, alignItems: 'center' }}
            >
              {pairCount === 2
                ? '2 genes selected.'
                : 'Select 2 genes to blend in the paired view.'}
            </Alert>
          )}

          <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 0.5, mb: 1 }}>
            <Typography variant="body2" sx={{ fontWeight: 'bold' }}>
              Total transcripts
            </Typography>
            <Typography variant="body2" sx={{ fontSize: '0.75rem', color: 'text.secondary' }}>
              ({totalTranscripts.toLocaleString()})
            </Typography>
            <Link
              component="button"
              variant="caption"
              onClick={() => {
                setSelection([]);
                setPasteNotFound([]);
              }}
              sx={{ ml: 'auto', [TOUCH]: { py: 1 } }}
            >
              Clear all
            </Link>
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

          <Box
            sx={{
              mb: 2,
              maxHeight: 'min(420px, 45vh)',
              overflowX: 'hidden',
              overflowY: 'auto',
              scrollbarWidth: 'thin',
            }}
          >
            {(groupedSelection?.selection ?? selection).map((selected, i) => {
              const name = selected.label;
              const groupHeader = groupedSelection?.headers.get(selected.value);
              const info = transcriptsData?.[name];

              // Check pairedData loading state
              const isPolygonLoading =
                isPairedMode && pairedTranscripts.includes(name) && !pairedData[name];
              const isPointLoading = !isPairedMode && !info;
              const isLoading = isPolygonLoading || isPointLoading;

              const color = transcriptColorOverrides[name] || colorMap[name] || [128, 128, 128];
              const geneCount = geneCounts[name];
              const share =
                geneCount !== undefined && totalTranscripts > 0
                  ? (geneCount / totalTranscripts) * 100
                  : null;

              // Counts colors the cells by one gene; Points can show one transcript
              // alone. Either way the chosen row is highlighted and the others dim.
              const focusName = isCountsMode
                ? focusedTranscript
                : viewType === 'points'
                  ? isolatedTranscript
                  : null;
              const isSingleGeneMode = isCountsMode || (viewType === 'points' && !!focusName);
              const isFocused = focusName === name;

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

              const row = (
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
                    minHeight: 32,
                    [TOUCH]: { minHeight: 40 },
                    cursor: isScoresMode ? 'default' : isPairDisabled ? 'not-allowed' : 'pointer',
                    pl: 0.5,
                    pr: 0.5,
                    borderRadius: '8px',
                    backgroundColor:
                      isFocused && isSingleGeneMode
                        ? (theme) => alpha(theme.palette.primary.main, 0.12)
                        : 'transparent',
                    transition: 'background-color 150ms',
                    ...enter(slideInLeft, { delay: stagger(i, 24, 6) }),
                    '&:hover': {
                      backgroundColor:
                        isPairDisabled || isScoresMode ? 'transparent' : 'action.hover',
                    },
                  }}
                >
                  {/* The ring marks the focused gene (Expression view / isolated points) */}
                  <Box
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      border: '2px solid',
                      borderColor: isFocused && isSingleGeneMode ? 'primary.main' : 'transparent',
                      borderRadius: '12px',
                      transition: 'border-color 200ms',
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

                  <Box sx={{ flexGrow: 1, minWidth: 0, py: 0.5 }}>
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
                        minWidth: 0,
                        fontSize: '0.8125rem',
                        lineHeight: 1.2,
                      }}
                    >
                      {isLoading ? (
                        <Box sx={{ display: 'flex', alignItems: 'center' }}>
                          {name} (<CustomLoadingCircle size={12} text="Loading..." />)
                        </Box>
                      ) : (
                        <Box
                          sx={{ display: 'flex', alignItems: 'center', gap: 0.5, width: '100%' }}
                        >
                          <span>{countsInfoText}</span>

                          {info?.isDownsampled && (
                            <Tooltip title="Downsampled for performance." arrow placement="right">
                              <Box
                                component="span"
                                sx={{
                                  display: 'flex',
                                  color: isGreyedOut ? 'text.disabled' : 'primary.main',
                                }}
                              >
                                <IconifyIcon
                                  icon="material-symbols-light:info-outline-rounded"
                                  width={20}
                                  height={20}
                                />
                              </Box>
                            </Tooltip>
                          )}

                          {isSingleGeneMode && isFocused && (
                            <Typography
                              component="span"
                              sx={{
                                fontStyle: 'italic',
                                color: 'primary.main',
                                fontSize: '0.75rem',
                                ml: 0.5,
                              }}
                            >
                              {isCountsMode ? '— Expression view' : '— Highlighted'}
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
                              sx={[
                                annotationFieldSx,
                                { ml: 'auto', width: 90, '& input': { py: 0.5 } },
                              ]}
                            />
                          )}
                        </Box>
                      )}
                    </Typography>

                    {/* Share of the selected transcripts: a thin bar, no text. Points view only. */}
                    {viewType === 'points' && share !== null && (
                      <Tooltip
                        title={`${name}: ${share.toFixed(1)}% of selected transcripts`}
                        placement="bottom-start"
                        arrow
                      >
                        <Box
                          sx={{
                            height: 4,
                            mt: 0.5,
                            borderRadius: 2,
                            overflow: 'hidden',
                            backgroundColor: 'rgba(128, 128, 128, 0.15)',
                          }}
                        >
                          <Box
                            sx={{
                              height: '100%',
                              width: `${Math.max(share, 1.5)}%`,
                              borderRadius: 2,
                              backgroundColor: `rgb(${color.join(',')})`,
                              opacity: isGreyedOut ? 0.3 : 0.9,
                              transition: 'width 400ms, opacity 200ms',
                            }}
                          />
                        </Box>
                      </Tooltip>
                    )}
                  </Box>

                  <Tooltip title="Remove gene" arrow>
                    <IconButton
                      size="small"
                      aria-label={`Remove ${name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelection((prev) => prev.filter((g) => g.label !== name));
                      }}
                      sx={{ ml: 0.5, color: 'text.secondary', [TOUCH]: { px: 0.5, py: 1 } }}
                    >
                      <IconifyIcon icon="material-symbols-light:close" width={18} height={18} />
                    </IconButton>
                  </Tooltip>
                </Box>
              );

              return groupHeader ? (
                <React.Fragment key={name}>
                  <Typography
                    variant="caption"
                    sx={{
                      display: 'block',
                      mt: i === 0 ? 0 : 1.25,
                      mb: 0.25,
                      px: 0.5,
                      color: 'text.secondary',
                      fontWeight: 600,
                    }}
                  >
                    {groupHeader}
                  </Typography>
                  {row}
                </React.Fragment>
              ) : (
                row
              );
            })}
          </Box>

          {/* The color legends float over the tissue (see TranscriptsLegend); only prompts and alerts stay here. */}
          {isCountsMode ? (
            <Box sx={{ mt: 2 }}>
              {!focusedTranscript ? (
                <Typography variant="body2">Select a gene to color cells by expression</Typography>
              ) : !expressionLoading && !expressionRange && !dismissedAlerts.countsNoExpr ? (
                <Alert severity="info" onClose={() => dismissAlert('countsNoExpr')}>
                  No per-cell gene expression found for this data set.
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
                        sx={annotationFieldSx}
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
                  {scoreMissing.length > 0 && (
                    <Alert severity="warning" sx={{ mt: 1 }} onClose={() => setScoreMissing([])}>
                      Not in the per-cell expression matrix (excluded from the score):{' '}
                      {scoreMissing.join(', ')}
                    </Alert>
                  )}
                </>
              )}
            </Box>
          ) : null}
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
  proportionalDensity: boolean;
  setProportionalDensity: SetState<boolean>;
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
  proportionalDensity,
  setProportionalDensity,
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
          {isScoresMode ? 'Gene scores' : 'Expression'} mode colors the cell polygons by expression.
          Adjust opacity, outline, and resolution in the Cells layer settings.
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
        proportionalDensity={proportionalDensity}
        setProportionalDensity={setProportionalDensity}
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
