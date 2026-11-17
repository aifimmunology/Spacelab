import * as React from 'react';
import {
  Box,
  ButtonBase,
  Typography,
  Slider,
  TextField,
  Tooltip,
  FormControl,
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
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import { Icon as IconifyIcon } from '@iconify/react';

import { annotationFieldSx } from './dropdownStyle';

import type { TranscriptsDropdownSelectionType, TranscriptsData } from '../config/types';
import CustomLoadingCircle from './Loading';
import ContinuousColorBar from '../components/ContinuousColorBar';
import { ColorSwatchPicker } from '../components/ColorSwatchPicker';
import { enter, slideInLeft, stagger } from './motion';
import { TOUCH } from './touch';
import { segmentedToggleSx } from './segmented';
import { GeneGroupSection } from './GeneGroups';
import { CustomGroupEditor } from './CustomGroupEditor';
import { GeneSearch } from './GeneSearch';
import {
  type GeneGroup,
  MAX_CUSTOM_GROUPS,
  groupKey,
  resolveGeneGroups,
} from '../utils/geneGroups';

const NO_GENES: string[] = [];
const NO_COMPOSITION: { color: [number, number, number]; n: number }[] = [];

// Order of the genes dropdown.
export type GeneSort = 'alphabetical' | 'abundance';

// Natural order (CD2 before CD10), ignoring case. One collator, reused by every sort.
const geneCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

// Key for the selected genes that are in no gene group.
const OTHER_GENES = '\u0000other';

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
  setHeatmapOpacity = () => {},
  heatmapGridSize = 30,
  setHeatmapGridSize = () => {},
  transcriptPointSize = 0.5,
  setTranscriptPointSize = () => {},
  transcriptPointOpacity = 0.75,
  setTranscriptPointOpacity = () => {},
  maxPointsPerTranscript,
  setMaxPointsPerTranscript,
  proportionalDensity = false,
  setProportionalDensity = () => {},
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
          {viewportStreaming && (
            <FormControlLabel
              sx={{ mt: 1.5, mr: 0 }}
              control={
                <Checkbox
                  size="small"
                  checked={proportionalDensity}
                  onChange={(e) => setProportionalDensity(e.target.checked)}
                />
              }
              label={
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  <Typography>Scale density by abundance</Typography>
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
          <Box sx={{ display: 'flex', alignItems: 'center', mt: viewportStreaming ? 1 : 2 }}>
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

// The entry point for a custom gene group, drawn like the dashed "+ gene" chips so it
// reads as "add one" without competing with the group headers.
function NewGroupButton({
  disabled,
  tooltip,
  onClick,
  push,
}: {
  disabled: boolean;
  tooltip: string;
  onClick: () => void;
  // Pushes the button to the row's right edge.
  push?: boolean;
}) {
  return (
    <Tooltip title={tooltip} arrow>
      <span style={push ? { marginLeft: 'auto' } : undefined}>
        <ButtonBase
          disabled={disabled}
          onClick={onClick}
          aria-label="New group"
          sx={{
            gap: 0.25,
            pl: 0.5,
            pr: 1,
            py: 0.25,
            borderRadius: '8px',
            border: '1px dashed',
            borderColor: 'divider',
            color: 'text.secondary',
            fontSize: '0.75rem',
            transition: 'border-color 150ms, color 150ms, background-color 150ms',
            '&:hover': {
              borderColor: 'primary.main',
              color: 'primary.main',
              backgroundColor: (theme) => alpha(theme.palette.primary.main, 0.06),
            },
            '&.Mui-disabled': { opacity: 0.5 },
            [TOUCH]: { py: 0.75 },
          }}
        >
          <IconifyIcon icon="material-symbols-light:add" width={16} height={16} />
          New group
        </ButtonBase>
      </span>
    </Tooltip>
  );
}

interface TranscriptsLayerMenuProps {
  isAvailable: boolean;
  viewType: string;
  isCountsMode: boolean;
  isScoresMode: boolean;
  transcriptNames: string[];
  // Each gene's transcripts in the tissue, aligned with transcriptNames; null when
  // the format doesn't give them up front, which sorts the dropdown alphabetically.
  geneTotals: number[] | null;
  geneSort: GeneSort;
  // The manifest's groups, then the user's own (the ones with an id), which can be edited.
  geneGroups: GeneGroup[];
  // Saves a custom group under `id`, or as a new one when `id` is null; returns the
  // group's id (null when nothing was saved). Stable.
  onSaveGroup: (id: string | null, name: string, genes: string[]) => string | null;
  onDeleteGroup: (id: string) => void;
  // Genes in no group that were turned off; the "Other genes" group lists them to turn back on.
  otherGenesOff: TranscriptsDropdownSelectionType;
  setOtherGenesOff: SetState<TranscriptsDropdownSelectionType>;
  // Folded or open per group; a group nobody has touched is open while it has genes on.
  groupOpen: Record<string, boolean>;
  setGroupOpen: SetState<Record<string, boolean>>;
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
  // The Cells layer is off, so Expression and Scores (which color it) draw nothing.
  cellsHidden?: boolean;
  onShowCells?: () => void;
}

// ---- Transcripts sidebar panel (gene picker, view-as modes, gene legend) ----
export function TranscriptsLayerMenu({
  isAvailable,
  viewType,
  isCountsMode,
  isScoresMode,
  transcriptNames,
  geneTotals,
  geneSort,
  geneGroups,
  onSaveGroup,
  onDeleteGroup,
  otherGenesOff,
  groupOpen,
  setGroupOpen,
  setOtherGenesOff,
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
  cellsHidden = false,
  onShowCells,
}: TranscriptsLayerMenuProps) {
  // Panels can hold 10k+ genes: build and sort the options once per gene list and
  // order (this menu re-renders on every pan/zoom frame), and cap what the
  // dropdown renders. Filtering keeps this order, so matches list in it too.
  const geneOptions = React.useMemo(() => {
    const options = transcriptNames.map((name, idx) => ({ label: name, value: idx }));
    const byName = (a: { label: string }, b: { label: string }) =>
      geneCollator.compare(a.label, b.label);
    if (geneSort === 'abundance' && geneTotals) {
      options.sort((a, b) => geneTotals[b.value] - geneTotals[a.value] || byName(a, b));
    } else {
      options.sort(byName);
    }
    return options;
  }, [transcriptNames, geneTotals, geneSort]);
  // Genes already added are listed below the field, so the dropdown only offers the rest.
  const addableGenes = React.useMemo(() => {
    const added = new Set(selection.map((g) => g.value));
    return geneOptions.filter((g) => !added.has(g.value));
  }, [geneOptions, selection]);
  // A pasted list adds every gene that matches the panel at once (ignoring case); the
  // rest are listed in a notice.
  const pasteGenes = React.useCallback(
    (tokens: string[]) => {
      const byLower = new Map<string, number>();
      transcriptNames.forEach((n, i) => {
        byLower.set(n.toLowerCase(), i);
      });
      const found: { label: string; value: number }[] = [];
      const notFound: string[] = [];
      for (const tok of tokens) {
        const idx = byLower.get(tok.toLowerCase());
        if (idx === undefined) notFound.push(tok);
        else found.push({ label: transcriptNames[idx], value: idx });
      }
      setSelection((prev) => {
        const have = new Set(prev.map((s) => s.value));
        return [...prev, ...found.filter((g) => !have.has(g.value) && have.add(g.value))];
      });
      setPasteNotFound(notFound);
    },
    [transcriptNames, setSelection, setPasteNotFound],
  );
  const resolvedGroups = React.useMemo(
    () => resolveGeneGroups(geneGroups, transcriptNames),
    [geneGroups, transcriptNames],
  );
  const inAGroup = React.useMemo(
    () => new Set(resolvedGroups.flatMap((g) => g.genes.map((x) => x.value))),
    [resolvedGroups],
  );
  // Each group with its selected genes, in the group's own order (a gene in several
  // groups is listed in each). Genes in no group form a last group, "Other genes":
  // the ones on, then the ones turned off, which it remembers like a manifest group.
  const groupSections = React.useMemo(() => {
    if (resolvedGroups.length === 0) return null;
    const byValue = new Map(selection.map((g) => [g.value, g]));
    const sections = resolvedGroups.map((group) => ({
      key: groupKey(group),
      group,
      rows: group.genes.flatMap((g) => byValue.get(g.value) ?? []),
    }));
    const otherOn = selection.filter((g) => !inAGroup.has(g.value));
    const otherOff = otherGenesOff.filter((g) => !inAGroup.has(g.value) && !byValue.has(g.value));
    if (otherOn.length + otherOff.length > 0) {
      sections.push({
        key: OTHER_GENES,
        group: { name: 'Other genes', active: false, missing: 0, genes: [...otherOn, ...otherOff] },
        rows: otherOn,
      });
    }
    return sections;
  }, [resolvedGroups, inAGroup, selection, otherGenesOff]);
  // Ungrouped genes going off are remembered, so "Other genes" can turn them back on.
  const rememberOff = React.useCallback(
    (genes: { label: string; value: number }[]) => {
      const ungrouped = genes.filter((g) => !inAGroup.has(g.value));
      if (ungrouped.length === 0) return;
      setOtherGenesOff((prev) => {
        const have = new Set(prev.map((g) => g.value));
        return [...prev, ...ungrouped.filter((g) => !have.has(g.value))];
      });
    },
    [inAGroup, setOtherGenesOff],
  );
  // Stable, so a folded GeneGroupSection skips re-rendering on pan/zoom.
  const toggleGroup = React.useCallback(
    (key: string, open: boolean) => setGroupOpen((prev) => ({ ...prev, [key]: !open })),
    [setGroupOpen],
  );
  // The custom group form: open for a new group (id null) or for the group with that id.
  const [editing, setEditing] = React.useState<{ id: string | null } | null>(null);
  // Given a section's key; stable (geneGroups changes only when a group is edited).
  const editGroup = React.useCallback(
    (key: string) => {
      const id = geneGroups.find((g) => groupKey(g) === key)?.id;
      if (id) setEditing({ id });
    },
    [geneGroups],
  );
  const closeEditor = React.useCallback(() => setEditing(null), []);
  // The form for a group that is gone (another tissue's groups, a restored link that made
  // new ids) would show empty fields and a Delete button that does nothing: close it.
  const editedGroupGone = !!editing?.id && !geneGroups.some((g) => g.id === editing.id);
  React.useEffect(() => {
    if (editedGroupGone) setEditing(null);
  }, [editedGroupGone]);
  // A group just made opens, so its genes are in view with chips to add more.
  const saveGroup = React.useCallback(
    (id: string | null, name: string, genes: string[]) => {
      const saved = onSaveGroup(id, name, genes);
      if (id === null && saved)
        setGroupOpen((prev) => ({ ...prev, [groupKey({ id: saved, name })]: true }));
    },
    [onSaveGroup, setGroupOpen],
  );
  const customCount = geneGroups.filter((g) => g.id).length;
  const selectedValues = React.useMemo(() => new Set(selection.map((g) => g.value)), [selection]);
  // The gene list is scrolled: a hairline then separates it from the controls above.
  const [listScrolled, setListScrolled] = React.useState(false);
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
  // Each group's transcript total and folded color bar, built once per change rather than
  // on every render (the menu re-renders on each pan/zoom frame).
  const groupSummaries = React.useMemo(() => {
    const colorOf = (name: string) =>
      (transcriptColorOverrides[name] || colorMap[name] || [128, 128, 128]) as [
        number,
        number,
        number,
      ];
    return new Map(
      (groupSections ?? []).map(({ key, rows }) => [
        key,
        {
          total: rows.reduce((a, g) => a + (geneCounts[g.label] ?? 0), 0),
          composition: rows.map((g) => ({ color: colorOf(g.label), n: geneCounts[g.label] ?? 0 })),
        },
      ]),
    );
  }, [groupSections, geneCounts, transcriptColorOverrides, colorMap]);
  if (!isAvailable) return null;

  const isPairedMode = viewType === 'paired';
  const pairCount = pairedTranscripts.length;
  const hasSelection = selection.length > 0;

  const isGroupOpen = (key: string, nRows: number) => groupOpen[key] ?? nRows > 0;
  const anyGroupOpen =
    !!groupSections && groupSections.some(({ key, rows }) => isGroupOpen(key, rows.length));
  const setAllGroupsOpen = (open: boolean) => {
    if (!groupSections) return;
    setGroupOpen(Object.fromEntries(groupSections.map(({ key }) => [key, open])));
  };
  const colorOf = (name: string): [number, number, number] =>
    (transcriptColorOverrides[name] || colorMap[name] || [128, 128, 128]) as [
      number,
      number,
      number,
    ];

  // Counts colors the cells by one gene; Points can show one transcript alone.
  // Either way the chosen row is highlighted and the others dim.
  const focusName = isCountsMode
    ? focusedTranscript
    : viewType === 'points'
      ? isolatedTranscript
      : null;
  const isSingleGeneMode = isCountsMode || (viewType === 'points' && !!focusName);

  // One selected gene: swatch, name, transcript count and (Points) its share of the
  // selected transcripts, plus the active view's control.
  const renderGeneRow = (selected: { label: string; value: number }, i: number, key: string) => {
    const name = selected.label;
    const info = transcriptsData?.[name];
    const isLoading = isPairedMode ? pairedTranscripts.includes(name) && !pairedData[name] : !info;
    const color = colorOf(name);
    const geneCount = geneCounts[name];
    const share =
      geneCount !== undefined && totalTranscripts > 0 ? (geneCount / totalTranscripts) * 100 : null;
    const isFocused = focusName === name;
    const isSelectedInPair = pairedTranscripts.includes(name);
    const isPairDisabled = isPairedMode && pairCount >= 2 && !isSelectedInPair;
    const isGreyedOut = isSingleGeneMode ? !isFocused : isPairedMode && isPairDisabled;
    const highlighted = isFocused && isSingleGeneMode;

    return (
      <Box
        key={key}
        onClick={() => !isPairDisabled && handleTranscriptClick(name)}
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 0.75,
          minHeight: 28,
          my: isScoresMode ? 0.5 : 0,
          [TOUCH]: { minHeight: 40 },
          cursor: isScoresMode ? 'default' : isPairDisabled ? 'not-allowed' : 'pointer',
          pl: 0.5,
          borderRadius: '6px',
          backgroundColor: highlighted
            ? (theme) => alpha(theme.palette.primary.main, 0.12)
            : 'transparent',
          boxShadow: (theme) =>
            highlighted ? `inset 0 0 0 1px ${alpha(theme.palette.primary.main, 0.5)}` : 'none',
          transition: 'background-color 150ms, box-shadow 200ms',
          ...enter(slideInLeft, { delay: stagger(i, 24, 6) }),
          '&:hover': {
            backgroundColor:
              isPairDisabled || isScoresMode || highlighted ? undefined : 'action.hover',
            '& .gene-remove': { opacity: 1 },
          },
        }}
      >
        <ColorSwatchPicker
          compact
          color={color}
          disabled={isGreyedOut}
          label={`Change ${name} color`}
          onColorChange={(newRgb) =>
            setTranscriptColorOverrides((prev) => ({ ...prev, [name]: newRgb }))
          }
        />

        <Box sx={{ flexGrow: 1, minWidth: 0, py: 0.25 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
            <Typography
              noWrap
              sx={{
                fontSize: '0.8125rem',
                lineHeight: 1.3,
                fontWeight: highlighted ? 600 : 400,
                color: isGreyedOut ? 'text.disabled' : 'text.primary',
                opacity: isGreyedOut ? 0.6 : 1,
                minWidth: 0,
              }}
            >
              {name}
            </Typography>
            {highlighted && (
              <Tooltip title={isCountsMode ? 'Coloring the cells' : 'Highlighted'} arrow>
                <Box component="span" sx={{ display: 'flex', color: 'primary.main' }}>
                  <IconifyIcon icon="material-symbols-light:visibility-outline" width={15} />
                </Box>
              </Tooltip>
            )}
            {info?.isDownsampled && (
              <Tooltip
                title={`Showing ${info.nDownsampledTranscripts.toLocaleString()} of ${info.nTotalTranscripts.toLocaleString()}, downsampled for performance.`}
                arrow
              >
                <Box
                  component="span"
                  sx={{ display: 'flex', color: isGreyedOut ? 'text.disabled' : 'primary.main' }}
                >
                  <IconifyIcon icon="material-symbols-light:info-outline-rounded" width={15} />
                </Box>
              </Tooltip>
            )}
            {!isScoresMode && !isPairedMode && (
              <Box
                sx={{
                  ml: 'auto',
                  flexShrink: 0,
                  fontSize: '0.7rem',
                  color: 'text.secondary',
                  opacity: isGreyedOut ? 0.6 : 1,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {isLoading ? (
                  <CustomLoadingCircle size={10} text="" />
                ) : (
                  info?.nTotalTranscripts.toLocaleString()
                )}
              </Box>
            )}
            {isPairedMode && isLoading && (
              <Box sx={{ ml: 'auto' }}>
                <CustomLoadingCircle size={10} text="" />
              </Box>
            )}
          </Box>

          {/* Share of the selected transcripts: a thin bar, no text. Points view only. */}
          {viewType === 'points' && share !== null && (
            <Tooltip
              title={`${name}: ${share.toFixed(1)}% of selected transcripts`}
              placement="bottom-start"
              arrow
            >
              <Box
                sx={{
                  height: 3,
                  mt: 0.375,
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

        {isPairedMode && (
          <Checkbox
            size="small"
            checked={isSelectedInPair}
            disabled={isPairDisabled}
            onClick={(e) => e.stopPropagation()}
            onChange={() => handlePairedTranscriptToggle(name)}
            slotProps={{ input: { 'aria-label': `Pair ${name}` } }}
            sx={{ p: 0.25 }}
          />
        )}

        {isScoresMode && (
          <Tooltip title="Weight" arrow placement="left">
            <TextField
              type="number"
              size="small"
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
              slotProps={{ htmlInput: { step: 0.1, 'aria-label': `${name} weight` } }}
              sx={[
                annotationFieldSx,
                {
                  width: 64,
                  flexShrink: 0,
                  '& input': { py: 0.375, px: 1, fontSize: '0.75rem', textAlign: 'right' },
                },
              ]}
            />
          </Tooltip>
        )}

        <Tooltip title="Remove gene" arrow>
          <IconButton
            className="gene-remove"
            size="small"
            aria-label={`Remove ${name}`}
            onClick={(e) => {
              e.stopPropagation();
              if (groupSections) rememberOff([selected]);
              setSelection((prev) => prev.filter((g) => g.label !== name));
            }}
            sx={{
              p: 0.25,
              color: 'text.secondary',
              opacity: 0.4,
              transition: 'opacity 150ms',
              '&:focus-visible': { opacity: 1 },
              [TOUCH]: { opacity: 1, px: 0.5, py: 1 },
            }}
          >
            <IconifyIcon icon="material-symbols-light:close" width={16} height={16} />
          </IconButton>
        </Tooltip>
      </Box>
    );
  };

  // The form for the group being made or edited. A new group starts with no genes.
  const renderEditor = () => {
    if (!editing || editedGroupGone) return null;
    const group = editing.id ? geneGroups.find((g) => g.id === editing.id) : undefined;
    return (
      <CustomGroupEditor
        key={editing.id ?? 'new'}
        id={editing.id}
        initialName={group?.name ?? ''}
        initialGenes={group ? group.genes : NO_GENES}
        takenNames={geneGroups.filter((g) => g.id !== editing.id).map((g) => g.name)}
        geneOptions={geneOptions}
        disabled={namesLoading}
        onSave={saveGroup}
        onDelete={onDeleteGroup}
        onClose={closeEditor}
      />
    );
  };
  const canAddGroup = !namesLoading && !editing && customCount < MAX_CUSTOM_GROUPS;
  const newGroupLabel =
    customCount >= MAX_CUSTOM_GROUPS
      ? `Up to ${MAX_CUSTOM_GROUPS} custom groups`
      : editing
        ? 'Finish the open group first'
        : 'Make a group of your own genes';

  return (
    // The search field and view controls stay put; the gene list scrolls under them.
    <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      <Box
        sx={{
          flexShrink: 0,
          px: 2,
          pt: 2,
          borderBottom: '1px solid',
          borderColor: listScrolled ? 'divider' : 'transparent',
          transition: 'border-color 150ms',
        }}
      >
        <Box sx={{ mb: 1.5 }}>
          <GeneSearch
            options={addableGenes}
            disabled={namesLoading}
            onPick={(picked) =>
              setSelection((prev) =>
                prev.some((g) => g.value === picked.value) ? prev : [...prev, picked],
              )
            }
            onPasteGenes={pasteGenes}
          />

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
                sx={segmentedToggleSx}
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
                    <IconifyIcon
                      icon="material-symbols-light:info-outline"
                      width={18}
                      height={18}
                    />
                  </IconButton>
                </Tooltip>
              )}
            </Box>

            {/* These two views draw on the cell polygons, not as transcripts. */}
            {(isCountsMode || isScoresMode) &&
              (cellsHidden ? (
                <Alert
                  severity="warning"
                  sx={{ mb: 1, py: 0, alignItems: 'center' }}
                  action={
                    <Button
                      color="inherit"
                      size="small"
                      onClick={onShowCells}
                      sx={{ textTransform: 'none' }}
                    >
                      Show
                    </Button>
                  }
                >
                  The Cells layer is hidden, so nothing is drawn.
                </Alert>
              ) : (
                <Typography
                  variant="caption"
                  sx={{ display: 'block', mt: -0.75, mb: 1.5, color: 'text.secondary' }}
                >
                  Colors the cell polygons
                </Typography>
              ))}

            {/* Mode-specific help notice, revealed by the info button above. */}
            {showModeHelp && (isPairedMode || isCountsMode || isScoresMode) && (
              <Alert severity="info" onClose={() => setShowModeHelp(false)} sx={{ mb: 1, py: 0 }}>
                {isPairedMode
                  ? 'The paired view bins and normalizes counts for each gene to show overlapping regions of high expression. Increasing the bin size or decreasing the upper bound in the settings may help visualize weaker signals.'
                  : isScoresMode
                    ? "Cell polygons are colored by a per-cell gene score: the weighted mean of the selected genes' expression (or Z scores). Adjust each gene's weight below, then click Calculate."
                    : "Cell polygons are colored by the selected gene's per-cell expression. Adjust opacity / outline / resolution in the settings."}
              </Alert>
            )}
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
          </>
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
        {editing && editing.id === null && renderEditor()}
        {!hasSelection && !groupSections ? (
          // The open form says what to do next; this would only repeat it.
          editing ? null : (
            <Box
              sx={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                py: 4,
              }}
            >
              <Box sx={{ opacity: 0.6, textAlign: 'center' }}>
                <IconifyIcon icon="material-symbols-light:genetics" width={40} height={40} />
                <Typography variant="body2" sx={{ mt: 1 }}>
                  Select or paste genes above to view transcripts
                </Typography>
              </Box>
              <Typography variant="caption" sx={{ mt: 2, mb: 0.75, color: 'text.secondary' }}>
                or build a reusable set
              </Typography>
              <NewGroupButton
                disabled={!canAddGroup}
                tooltip={newGroupLabel}
                onClick={() => setEditing({ id: null })}
              />
            </Box>
          )
        ) : (
          <>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mb: 0.75, px: 0.5 }}>
              {groupSections && (
                <Tooltip title={anyGroupOpen ? 'Collapse all groups' : 'Expand all groups'} arrow>
                  <IconButton
                    size="small"
                    aria-label={anyGroupOpen ? 'Collapse all groups' : 'Expand all groups'}
                    onClick={() => setAllGroupsOpen(!anyGroupOpen)}
                    sx={{ p: 0.25, color: 'text.secondary' }}
                  >
                    <IconifyIcon
                      icon={
                        anyGroupOpen
                          ? 'material-symbols-light:unfold-less'
                          : 'material-symbols-light:unfold-more'
                      }
                      width={18}
                      height={18}
                    />
                  </IconButton>
                </Tooltip>
              )}
              <Typography
                variant="caption"
                sx={{ color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}
              >
                {hasSelection ? (
                  <>
                    <Box component="span" sx={{ color: 'text.primary', fontWeight: 600 }}>
                      {selection.length} {selection.length === 1 ? 'gene' : 'genes'}
                    </Box>
                    {totalTranscripts > 0 && ` · ${totalTranscripts.toLocaleString()} transcripts`}
                  </>
                ) : (
                  'Turn on a group, or search for genes above'
                )}
              </Typography>
              <NewGroupButton
                push
                disabled={!canAddGroup}
                tooltip={newGroupLabel}
                onClick={() => setEditing({ id: null })}
              />
              {hasSelection && (
                <Link
                  component="button"
                  variant="caption"
                  onClick={() => {
                    setSelection([]);
                    setOtherGenesOff([]);
                    setPasteNotFound([]);
                  }}
                  sx={{ [TOUCH]: { py: 1 } }}
                >
                  Clear all
                </Link>
              )}
            </Box>

            {hasSelection && isScoresMode && (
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
              {groupSections
                ? groupSections.map(({ key, group, rows }, gi) => {
                    if (group.id && editing?.id === group.id) return renderEditor();
                    const open = isGroupOpen(key, rows.length);
                    const summary = groupSummaries.get(key);
                    // The lit gene's group wears its highlight too, so the gene is findable folded.
                    const highlight =
                      focusName && rows.some((g) => g.label === focusName)
                        ? isCountsMode
                          ? `${focusName} is coloring the cells`
                          : `${focusName} is shown alone`
                        : undefined;
                    return (
                      <GeneGroupSection
                        key={key}
                        groupKey={key}
                        group={group}
                        index={gi}
                        selected={selectedValues}
                        setSelection={setSelection}
                        onGenesOff={rememberOff}
                        onEdit={group.id ? editGroup : undefined}
                        open={open}
                        onToggleOpen={toggleGroup}
                        highlight={highlight}
                        total={summary?.total ?? 0}
                        composition={summary?.composition ?? NO_COMPOSITION}
                      >
                        {/* A folded group's rows are never mounted, so don't build them. */}
                        {open && rows.map((g, i) => renderGeneRow(g, i, `${key}:${g.label}`))}
                      </GeneGroupSection>
                    );
                  })
                : selection.map((g, i) => renderGeneRow(g, i, g.label))}
            </Box>

            {/* The color legends float over the tissue (see TranscriptsLegend); only prompts and alerts stay here. */}
            {!hasSelection ? null : isCountsMode ? (
              <Box sx={{ mt: 2 }}>
                {!focusedTranscript ? (
                  <Typography variant="body2">
                    Select a gene to color cells by expression
                  </Typography>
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
    </Box>
  );
}

interface TranscriptsLayerSettingsProps {
  isAvailable: boolean;
  isCountsMode: boolean;
  isScoresMode: boolean;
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
  geneSort: GeneSort;
  setGeneSort: SetState<GeneSort>;
  // Per-gene totals are known (the streamed store); otherwise the dropdown is A–Z only.
  canSortByAbundance: boolean;
  // The Cells layer's settings panel, for Expression and Scores.
  renderCellsSettings?: () => React.ReactNode;
}

function GeneSortToggle({
  geneSort,
  setGeneSort,
}: {
  geneSort: GeneSort;
  setGeneSort: SetState<GeneSort>;
}) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mt: 1 }}>
      <Tooltip title="Order of the genes dropdown" placement="top" arrow>
        <Typography sx={{ whiteSpace: 'nowrap' }}>Sort dropdown by</Typography>
      </Tooltip>
      <ToggleButtonGroup
        value={geneSort}
        exclusive
        size="small"
        onChange={(_, next: GeneSort | null) => next && setGeneSort(next)}
        aria-label="Sort genes"
        sx={segmentedToggleSx}
      >
        <ToggleButton value="alphabetical">A–Z</ToggleButton>
        <ToggleButton value="abundance">Abundance</ToggleButton>
      </ToggleButtonGroup>
    </Box>
  );
}

// Settings (sliders + button groups) rendered in the separate settings panel.
export function TranscriptsLayerSettings({
  isAvailable,
  isCountsMode,
  isScoresMode,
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
  geneSort,
  setGeneSort,
  canSortByAbundance,
  renderCellsSettings,
}: TranscriptsLayerSettingsProps) {
  // Shown with no gene selected too, so the budget/size can be set up front.
  if (!isAvailable) return null;
  // The dropdown's order applies in every view mode.
  const sortToggle = canSortByAbundance && (
    <GeneSortToggle geneSort={geneSort} setGeneSort={setGeneSort} />
  );
  // Expression and Scores draw on the cell polygons, so their settings are the
  // Cells layer's own panel (one shared state), shown here too.
  if (isCountsMode || isScoresMode) {
    return (
      <Box sx={{ p: 1 }}>
        {sortToggle}
        <Typography
          variant="caption"
          sx={{ display: 'block', mt: sortToggle ? 2.5 : 1, color: 'text.secondary' }}
        >
          Cell polygons · shared with the Cells layer
        </Typography>
        {/* Its panel brings its own padding. */}
        {renderCellsSettings && <Box sx={{ mx: -1, mt: -1 }}>{renderCellsSettings()}</Box>}
      </Box>
    );
  }
  return (
    <Box sx={{ p: 1 }}>
      {sortToggle}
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
