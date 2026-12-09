import React from 'react';
import {
  Box,
  Typography,
  Slider,
  CircularProgress,
  Alert,
  Autocomplete,
  TextField,
  Checkbox,
  IconButton,
  ToggleButtonGroup,
  ToggleButton,
  MenuItem,
  Tooltip,
  Button,
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import { Icon } from '@iconify/react';

import type {
  CellAnnotationsColorMapType,
  CellsDataStateType,
  PolygonResolutionModeType,
  binaryPolygonDataType,
  CellAnnotationOptionType,
  CelltypeHierarchy,
  SegmentationOption,
} from '../config/types';
import { sumCellCountsOfVisibleGroups } from '../utils/functions';
import { legendGroups } from '../utils/legendOrder';
import CustomLoadingCircle from './Loading';
import ContinuousColorBar from '../components/ContinuousColorBar';
import ProportionBarRow from '../components/ProportionBarRow';
import ValueHistogram from '../components/ValueHistogram';
import { ColorSwatchPicker } from '../components/ColorSwatchPicker';
import { enter, slideInLeft, stagger } from './motion';
import { TOUCH } from './touch';
import {
  annotationFieldSx,
  annotationPopupSlotProps,
  dropdownInputSlotProps,
} from './dropdownStyle';
import { segmentedToggleSx } from './segmented';

// Setter shape returned by useCellsLayer's per-dataset state hook.
type SetState<T> = (action: T | ((prev: T) => T)) => void;

// The secondary annotation: a categorical column counted within each primary group.
interface SecondaryAnnotationProps {
  selection: { label: string; value: string } | null;
  // False when the primary annotation isn't categorical (or is "None").
  available: boolean;
  loading: boolean;
  alert: string | null;
  onDismissAlert: () => void;
  onChange: (key: string | null) => void;
  // Cells per (primary code, secondary category), once counted for the current pair.
  breakdown: {
    label: string;
    // Per primary group: its secondary categories largest first, and their total.
    rows: BreakdownRow[][];
    totals: number[];
    colors: Record<string, [number, number, number]>;
  } | null;
  // Prefix of the collapsedCellGroups key of each primary row's breakdown.
  breakdownKeyPrefix: string;
  heatmapOpen: boolean;
  onToggleHeatmap: () => void;
}

type BreakdownRow = { cat: string; count: number };
const NO_BREAKDOWN_ROWS: BreakdownRow[] = [];

interface SecondaryBreakdownProps {
  rows: BreakdownRow[];
  total: number;
  label: string;
  colors: Record<string, [number, number, number]>;
  dimmed: boolean;
  open: boolean;
  showAll: boolean;
  breakdownKey: string;
  onToggleShowAll: (key: string) => void;
}

// One primary group's secondary breakdown. Memoized: the legend re-renders on every
// pan and zoom, and a group's rows change only when its counts do.
const SecondaryBreakdown = React.memo(function SecondaryBreakdown({
  rows,
  total,
  label,
  colors,
  dimmed,
  open,
  showAll,
  breakdownKey,
  onToggleShowAll,
}: SecondaryBreakdownProps) {
  return (
    <Box
      // 4px in: the primary bar's own left margin
      sx={{
        gridColumn: 2,
        ml: 0.5,
        mt: 0.25,
        mb: 0.75,
        opacity: dimmed ? 0.5 : 1,
      }}
    >
      {rows.length === 0 ? (
        <Typography variant="caption" sx={{ opacity: 0.6 }}>
          No {label} labels in this group
        </Typography>
      ) : (
        <>
          <Box
            sx={{
              display: 'flex',
              gap: '2px',
              height: 6,
              mt: 0.25,
            }}
          >
            {rows.map((row) => {
              const share = (row.count / total) * 100;
              const [r, g, b] = colors[row.cat] ?? [128, 128, 128];
              return (
                <Tooltip
                  key={row.cat}
                  title={`${row.cat}: ${row.count.toLocaleString()} (${share.toFixed(1)}%)`}
                  placement="top"
                  arrow
                >
                  <Box
                    sx={{
                      flexGrow: row.count,
                      flexBasis: 0,
                      minWidth: '3px',
                      borderRadius: '3px',
                      backgroundColor: `rgb(${r}, ${g}, ${b})`,
                    }}
                  />
                </Tooltip>
              );
            })}
          </Box>
          {open && (
            // pr: as far in as the primary bar's text, off the scrollbar
            <Box sx={{ mt: 0.75, pr: 0.75 }}>
              {(showAll ? rows : rows.slice(0, BREAKDOWN_ROWS_SHOWN)).map((row) => {
                const share = (row.count / total) * 100;
                const [r, g, b] = colors[row.cat] ?? [128, 128, 128];
                return (
                  <Box
                    key={row.cat}
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 0.75,
                      height: 18,
                      [TOUCH]: { height: 28 },
                    }}
                  >
                    <Box
                      sx={{
                        width: 8,
                        height: 8,
                        borderRadius: '50%',
                        flexShrink: 0,
                        backgroundColor: `rgb(${r}, ${g}, ${b})`,
                      }}
                    />
                    <Typography
                      noWrap
                      title={row.cat}
                      sx={{ flex: 1, minWidth: 0, fontSize: '0.75rem' }}
                    >
                      {row.cat}
                    </Typography>
                    <Typography
                      sx={{
                        fontSize: '0.7rem',
                        color: 'text.secondary',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {row.count.toLocaleString()}
                    </Typography>
                    <Typography
                      sx={{
                        width: 44,
                        textAlign: 'right',
                        fontSize: '0.75rem',
                        fontWeight: 600,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {share.toFixed(1)}%
                    </Typography>
                  </Box>
                );
              })}
              {rows.length > BREAKDOWN_ROWS_SHOWN && (
                <Typography
                  role="button"
                  tabIndex={0}
                  onClick={() => onToggleShowAll(breakdownKey)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onToggleShowAll(breakdownKey);
                    }
                  }}
                  sx={{
                    mt: 0.25,
                    fontSize: '0.7rem',
                    color: 'primary.main',
                    cursor: 'pointer',
                    width: 'fit-content',
                  }}
                >
                  {showAll ? 'Show fewer' : `Show ${rows.length - BREAKDOWN_ROWS_SHOWN} more`}
                </Typography>
              )}
            </Box>
          )}
        </>
      )}
    </Box>
  );
});

interface CellsLayerMenuProps {
  cellAnnotationDropdownOptions: CellAnnotationOptionType[];
  isLoadingAnnotations: boolean;
  cellsDataState: CellsDataStateType;
  setCellsDataState: SetState<CellsDataStateType>;
  onCellAnnotationSelected?: () => void;
  // Set while the Transcripts layer colors the cells (Expression or Scores); the
  // annotation below is kept but not drawn until it ends.
  expressionOverlay: { kind: 'expression' | 'scores'; gene: string | null } | null;
  handleCellAnnotationsChange: (event: React.SyntheticEvent, selectedKey: string) => void;
  setBinaryPolygonData: (data: binaryPolygonDataType | null) => void;
  setIsLoadingPolygonAnnotations: (loading: boolean) => void;
  cellsGeometryLoading: boolean;
  isLoadingPolygonAnnotations: boolean;
  continuousScale: [number, number, number][];
  layerVisibility: Record<number, boolean>;
  handleCellLayerVisibilityChange: (layerIndex: number, visible: boolean) => void;
  handleToggleAllCellLayers: () => void;
  hasCellGroups: boolean;
  allCellGroupsCollapsed: boolean;
  handleToggleAllCellGroups: () => void;
  collapsedCellGroups: Record<string, boolean>;
  setCollapsedCellGroups: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  celltypeHierarchy: CelltypeHierarchy;
  cellAnnotationsColorMap: CellAnnotationsColorMapType;
  cellColorOverrides: Record<string, [number, number, number]>;
  setCellColorOverrides: SetState<Record<string, [number, number, number]>>;
  categoryLimitAlert: string | null;
  onDismissCategoryLimitAlert: () => void;
  segmentations: SegmentationOption[];
  selectedSegmentationPath: string | null; // null = the tissue's own (Xenium) outlines
  onSegmentationChange: (path: string | null) => void;
  segmentationAlert: { severity: 'error' | 'warning'; message: string } | null;
  secondaryAnnotation: SecondaryAnnotationProps;
  cellsMenuAlignment: string;
  handleCellsMenuTypeChange: (event: React.MouseEvent<HTMLElement>, newAlignment: string) => void;
}

// Secondary categories listed under a group before "Show more".
const BREAKDOWN_ROWS_SHOWN = 5;

// Select value standing in for "the default segmentation" (null), and the name
// it is shown under.
const DEFAULT_SEGMENTATION = '__default__';
const DEFAULT_SEGMENTATION_LABEL = 'Xenium segmentations';

// ---- Cells sidebar panel (annotation dropdown, legend, proportion bars) ----
export function CellsLayerMenu({
  cellAnnotationDropdownOptions,
  isLoadingAnnotations,
  cellsDataState,
  setCellsDataState,
  onCellAnnotationSelected,
  expressionOverlay,
  handleCellAnnotationsChange,
  setBinaryPolygonData,
  setIsLoadingPolygonAnnotations,
  cellsGeometryLoading,
  isLoadingPolygonAnnotations,
  continuousScale,
  layerVisibility,
  handleCellLayerVisibilityChange,
  handleToggleAllCellLayers,
  hasCellGroups,
  allCellGroupsCollapsed,
  handleToggleAllCellGroups,
  collapsedCellGroups,
  setCollapsedCellGroups,
  celltypeHierarchy,
  cellAnnotationsColorMap,
  cellColorOverrides,
  setCellColorOverrides,
  categoryLimitAlert,
  onDismissCategoryLimitAlert,
  segmentations,
  selectedSegmentationPath,
  onSegmentationChange,
  segmentationAlert,
  secondaryAnnotation,
  cellsMenuAlignment,
  handleCellsMenuTypeChange,
}: CellsLayerMenuProps) {
  const allLayersVisible = Object.values(layerVisibility).every((v) => v);
  // Groups whose secondary list shows every category, not just the top few.
  const [showAllBreakdowns, setShowAllBreakdowns] = React.useState<Record<string, boolean>>({});
  const toggleShowAll = React.useCallback(
    (key: string) => setShowAllBreakdowns((prev) => ({ ...prev, [key]: !prev[key] })),
    [],
  );

  const annotation = cellsDataState.cellAnnotationsSelection;
  // The kept annotation's legend, dimmed while the overlay draws instead of it.
  const overlaidSx = expressionOverlay ? { opacity: 0.45, transition: 'opacity 150ms' } : {};

  return (
    <Box sx={{ p: 1, flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      {expressionOverlay && (
        <Alert
          severity="info"
          icon={<Icon icon="material-symbols-light:genetics" width={20} height={20} />}
          // One line; a long gene name is cut short, and the hover title has it all.
          title={`Set in the Transcripts layer's View as`}
          sx={{
            mb: 2,
            flexShrink: 0,
            alignItems: 'center',
            '& .MuiAlert-message': {
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            },
          }}
          action={
            <Button
              color="inherit"
              size="small"
              onClick={() => onCellAnnotationSelected?.()}
              sx={{ textTransform: 'none', whiteSpace: 'nowrap' }}
            >
              {annotation ? 'Undo' : 'Turn off'}
            </Button>
          }
        >
          {expressionOverlay.kind === 'scores'
            ? 'Colored by gene score'
            : `Colored by ${expressionOverlay.gene ?? 'gene'} expression`}
        </Alert>
      )}
      {segmentations.length > 0 && (
        <Box sx={{ mb: 2, flexShrink: 0 }}>
          <TextField
            select
            label="Segmentation"
            size="small"
            fullWidth
            value={selectedSegmentationPath ?? DEFAULT_SEGMENTATION}
            onChange={(e) =>
              onSegmentationChange(e.target.value === DEFAULT_SEGMENTATION ? null : e.target.value)
            }
          >
            {/* the manifest's segmentations in the manifest's order, the tissue's own last */}
            {segmentations.map((s) => (
              <MenuItem key={s.path} value={s.path}>
                {s.label}
              </MenuItem>
            ))}
            <MenuItem value={DEFAULT_SEGMENTATION}>{DEFAULT_SEGMENTATION_LABEL}</MenuItem>
          </TextField>
        </Box>
      )}
      {segmentationAlert && (
        <Alert severity={segmentationAlert.severity} sx={{ mb: 2, flexShrink: 0 }}>
          {segmentationAlert.message}
        </Alert>
      )}
      <Box sx={{ mb: 2, flexShrink: 0 }}>
        <Autocomplete<CellAnnotationOptionType, false, false, false>
          // A refused pick (too many categories) leaves `value` unchanged, which
          // MUI doesn't treat as a reason to reset the typed text; remounting
          // puts the plotted column's label back.
          key={categoryLimitAlert ?? 'plottable'}
          options={cellAnnotationDropdownOptions}
          loading={isLoadingAnnotations}
          value={cellsDataState.cellAnnotationsSelection}
          onChange={(_event: React.SyntheticEvent, newValue: CellAnnotationOptionType | null) => {
            // A user annotation change is the "most recent" coloring action — exit
            // the counts/expression overlay so the annotation is what's plotted.
            onCellAnnotationSelected?.();
            if (!newValue) {
              setCellsDataState((prev) => ({
                ...prev,
                cellAnnotationsSelection: null,
                cellAnnotationsCodes: {},
                cellAnnotationsCats: [],
                annotationType: 'categorical',
                continuousValues: null,
                continuousRange: null,
              }));
              setBinaryPolygonData(null);
              setIsLoadingPolygonAnnotations(false);
              return;
            }
            handleCellAnnotationsChange(_event, newValue.value);
          }}
          renderInput={(params) => {
            // Safely extract MUI's internal Autocomplete bindings, bypassing the strict TS deprecation
            const inputBindings = (params as any).slotProps?.input ?? (params as any).InputProps;

            return (
              <TextField
                {...params}
                label="Cell annotations"
                variant="outlined"
                placeholder="Select annotations"
                slotProps={dropdownInputSlotProps(
                  params,
                  'material-symbols-light:palette-outline',
                  <React.Fragment>
                    {isLoadingAnnotations ? <CircularProgress color="inherit" size={20} /> : null}
                    {inputBindings?.endAdornment}
                  </React.Fragment>,
                )}
              />
            );
          }}
          fullWidth
          size="small"
          sx={annotationFieldSx}
          slotProps={annotationPopupSlotProps}
          isOptionEqualToValue={(option, value) => option.value === value.value}
        />
        {categoryLimitAlert && (
          <Alert severity="warning" sx={{ mt: 1 }} onClose={onDismissCategoryLimitAlert}>
            {categoryLimitAlert}
          </Alert>
        )}
        {/* Counted within each primary group in the legend below; never colors cells.
            Offered only once the primary annotation is categorical. */}
        {secondaryAnnotation.available && (
          <>
            <Box sx={{ mt: 1.5, display: 'flex', alignItems: 'center', gap: 1 }}>
              <Autocomplete<CellAnnotationOptionType, false, false, false>
                options={cellAnnotationDropdownOptions.filter((o) => o.value !== 'None')}
                loading={isLoadingAnnotations || secondaryAnnotation.loading}
                value={secondaryAnnotation.selection}
                onChange={(_event, newValue) =>
                  secondaryAnnotation.onChange(newValue?.value ?? null)
                }
                renderInput={(params) => (
                  <TextField
                    {...params}
                    label="Secondary annotation"
                    variant="outlined"
                    placeholder="Fraction within each group"
                    slotProps={dropdownInputSlotProps(
                      params,
                      'material-symbols-light:full-stacked-bar-chart-rounded',
                    )}
                  />
                )}
                fullWidth
                size="small"
                sx={annotationFieldSx}
                slotProps={annotationPopupSlotProps}
                isOptionEqualToValue={(option, value) => option.value === value.value}
              />
              <Button
                disableElevation
                disableRipple
                disabled={!secondaryAnnotation.breakdown}
                onClick={secondaryAnnotation.onToggleHeatmap}
                aria-pressed={secondaryAnnotation.heatmapOpen}
                startIcon={
                  <Icon icon="material-symbols-light:left-panel-open-outline-rounded" width={18} />
                }
                sx={(theme) => {
                  const ink = theme.palette.text.primary;
                  const accent = theme.palette.primary.main;
                  const open = secondaryAnnotation.heatmapOpen;
                  return {
                    flexShrink: 0,
                    height: 40,
                    px: 1.5,
                    whiteSpace: 'nowrap',
                    textTransform: 'none',
                    fontSize: '0.8125rem',
                    fontWeight: 500,
                    borderRadius: '10px',
                    color: open ? accent : theme.palette.text.secondary,
                    backgroundColor: open ? alpha(accent, 0.12) : alpha(ink, 0.04),
                    boxShadow: `inset 0 0 0 1px ${open ? alpha(accent, 0.4) : alpha(ink, 0.12)}`,
                    transition: 'background-color 150ms, box-shadow 150ms, color 150ms',
                    '& .MuiButton-startIcon': { mr: 0.75, ml: 0 },
                    '&:hover': {
                      backgroundColor: open ? alpha(accent, 0.18) : alpha(ink, 0.07),
                      boxShadow: `inset 0 0 0 1px ${open ? accent : alpha(ink, 0.28)}`,
                      color: open ? accent : ink,
                    },
                    '&:focus-visible': { boxShadow: `0 0 0 3px ${alpha(accent, 0.18)}` },
                    '&.Mui-disabled': { opacity: 0.45, color: theme.palette.text.secondary },
                  };
                }}
              >
                View heatmap
              </Button>
            </Box>
            {secondaryAnnotation.alert && (
              <Alert severity="warning" sx={{ mt: 1 }} onClose={secondaryAnnotation.onDismissAlert}>
                {secondaryAnnotation.alert}
              </Alert>
            )}
          </>
        )}
        {(annotation || expressionOverlay) && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mt: 1.5 }}>
            <Typography
              variant="caption"
              sx={{ flexShrink: 0, color: 'text.secondary', fontWeight: 600 }}
            >
              View as
            </Typography>
            <ToggleButtonGroup
              exclusive
              size="small"
              value={cellsMenuAlignment}
              onChange={handleCellsMenuTypeChange}
              aria-label="View cells as"
              sx={segmentedToggleSx}
            >
              <ToggleButton value="solid" sx={{ gap: 0.5 }}>
                <Icon icon="material-symbols-light:pentagon-rounded" width={15} height={15} />
                Solid
              </ToggleButton>
              <ToggleButton value="outline" sx={{ gap: 0.5 }}>
                <Icon
                  icon="material-symbols-light:pentagon-outline-rounded"
                  width={15}
                  height={15}
                />
                Outline
              </ToggleButton>
              <ToggleButton value="points" sx={{ gap: 0.5 }}>
                <Icon icon="material-symbols-light:scatter-plot-outline" width={15} height={15} />
                Points
              </ToggleButton>
            </ToggleButtonGroup>
          </Box>
        )}
        {/* The geometry download is the outer wait: while it runs, an annotation
            can already be picked and will draw the moment the vertices land. */}
        {cellsGeometryLoading ? (
          <Box sx={{ mt: 1, mb: 1 }}>
            <CustomLoadingCircle size={24} text={'Loading cell polygons...'} />
          </Box>
        ) : (
          isLoadingPolygonAnnotations && (
            <Box sx={{ mt: 1, mb: 1 }}>
              <CustomLoadingCircle size={24} text={'Loading cells...'} />
            </Box>
          )
        )}
      </Box>

      {!annotation &&
        !expressionOverlay &&
        !isLoadingPolygonAnnotations &&
        !cellsGeometryLoading && (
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
            <Icon icon="material-symbols-light:scatter-plot-outline" width={40} height={40} />
            <Typography variant="body2" sx={{ mt: 1 }}>
              Select cell annotations to begin
            </Typography>
          </Box>
        )}

      {cellsDataState.annotationType === 'continuous' && cellsDataState.continuousRange && (
        <Box sx={{ mb: 2, flexShrink: 0, ...overlaidSx }}>
          {cellsDataState.cellAnnotationsSelection?.label && (
            <Typography variant="body2" sx={{ mb: 1 }}>
              {cellsDataState.cellAnnotationsSelection.label}
            </Typography>
          )}
          {/* distribution of values, viridis-colored to match the scale bar */}
          {cellsDataState.continuousValues && (
            <ValueHistogram
              values={cellsDataState.continuousValues}
              range={cellsDataState.continuousRange}
              stops={continuousScale}
            />
          )}
          <ContinuousColorBar range={cellsDataState.continuousRange} stops={continuousScale} />
        </Box>
      )}

      {cellsDataState.annotationType !== 'continuous' &&
        cellsDataState.cellAnnotationsCats.length > 0 && (
          <Box
            sx={{
              mb: 2,
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              ...overlaidSx,
            }}
          >
            {/* check/uncheck all and expand/collapse all on the left, in line with the
                row checkboxes below; the total cell count right-justified */}
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1, flexShrink: 0 }}>
              <Box sx={{ display: 'flex', gap: 0.5, flexShrink: 0 }}>
                {hasCellGroups && (
                  <Tooltip title={allCellGroupsCollapsed ? 'Expand all' : 'Collapse all'}>
                    <IconButton
                      size="small"
                      sx={{ p: 0.25, [TOUCH]: { p: 0.75 } }}
                      aria-label={allCellGroupsCollapsed ? 'Expand all' : 'Collapse all'}
                      onClick={handleToggleAllCellGroups}
                    >
                      <Icon
                        icon={
                          allCellGroupsCollapsed
                            ? 'material-symbols-light:unfold-more'
                            : 'material-symbols-light:unfold-less'
                        }
                        width={20}
                        height={20}
                      />
                    </IconButton>
                  </Tooltip>
                )}
                <Tooltip title={allLayersVisible ? 'Uncheck all' : 'Check all'}>
                  <IconButton
                    size="small"
                    // same padding as the row checkboxes, so the icons line up above them
                    sx={{ p: 0.25, [TOUCH]: { p: 0.75 } }}
                    aria-label={allLayersVisible ? 'Uncheck all' : 'Check all'}
                    onClick={handleToggleAllCellLayers}
                  >
                    <Icon
                      icon={
                        allLayersVisible
                          ? 'material-symbols-light:indeterminate-check-box-outline'
                          : 'material-symbols-light:check-box-outline-rounded'
                      }
                      width={20}
                      height={20}
                    />
                  </IconButton>
                </Tooltip>
              </Box>
              {/* The plotted annotation and the number of cells shown. The name shortens
                  to fit; the count never does. */}
              <Box
                sx={{
                  display: 'flex',
                  minWidth: 0,
                  ml: 'auto',
                  gap: 0.5,
                  fontWeight: 'bold',
                }}
              >
                <Typography
                  variant="body2"
                  noWrap
                  title={cellsDataState.cellAnnotationsSelection?.label}
                  sx={{ fontWeight: 'inherit', minWidth: 0 }}
                >
                  {cellsDataState.cellAnnotationsSelection?.label}
                </Typography>
                <Typography
                  variant="body2"
                  sx={{
                    flexShrink: 0,
                    fontSize: '0.75rem',
                    fontWeight: 'normal',
                    color: 'text.secondary',
                    alignSelf: 'center',
                  }}
                >
                  (
                  {sumCellCountsOfVisibleGroups(
                    cellsDataState.cellAnnotationsCodes,
                    layerVisibility,
                  ).toLocaleString()}
                  )
                </Typography>
              </Box>
            </Box>

            <Box
              sx={{
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                paddingRight: '8px',
              }}
            >
              {(() => {
                const { grouped: shouldGroup, groups } = legendGroups(
                  cellsDataState.cellAnnotationsCats,
                  cellsDataState.cellAnnotationsCodes,
                  celltypeHierarchy,
                  cellsDataState.cellAnnotationsSelection?.value,
                );

                // total across all cell types, for per-row proportion bars
                const totalCells = cellsDataState.cellAnnotationsCats.reduce(
                  (sum: number, _cat: string, i: number) =>
                    sum + (cellsDataState.cellAnnotationsCodes[i]?.length || 0),
                  0,
                );

                const renderLegendItem = (celltype: string, idx: number, order = 0) => {
                  const color = cellColorOverrides[celltype] ||
                    cellAnnotationsColorMap[celltype] || [128, 128, 128];
                  const positions = cellsDataState.cellAnnotationsCodes[idx];
                  const count = positions ? positions.length : 0;
                  const isVisible = layerVisibility[idx] !== false;
                  const pct = totalCells > 0 ? (count / totalCells) * 100 : 0;

                  const breakdown = secondaryAnnotation.breakdown;
                  const breakdownKey = secondaryAnnotation.breakdownKeyPrefix + celltype;
                  // Collapsed unless explicitly opened (false): a long list under every
                  // group would bury the primary rows.
                  const breakdownOpen = collapsedCellGroups[breakdownKey] === false;
                  const showAllBreakdown = !!showAllBreakdowns[breakdownKey];
                  const breakdownRows = breakdown?.rows[idx] ?? NO_BREAKDOWN_ROWS;
                  // Relative to the group's cells that have a secondary label.
                  const breakdownTotal = breakdown?.totals[idx] ?? 0;

                  return (
                    // Two columns: the controls (as wide as they are), then the bar. The
                    // secondary strip and list sit in the second column, so they start
                    // where the primary bar starts and end where it ends.
                    <Box
                      key={celltype}
                      data-celltype={celltype}
                      sx={{
                        display: 'grid',
                        gridTemplateColumns: 'auto minmax(0, 1fr)',
                        // Keeps the bars off the scrollbar; the secondary strip shares the edge.
                        pr: 1,
                        mb: 0.25,
                        ...enter(slideInLeft, { delay: stagger(order) }),
                      }}
                    >
                      <Box
                        sx={{
                          height: 22,
                          display: 'flex',
                          alignItems: 'center',
                          [TOUCH]: { height: 34 },
                        }}
                      >
                        {breakdown && (
                          <IconButton
                            size="small"
                            // Taller, not wider: the bars need the room.
                            sx={{ p: 0, mr: 0.25, flexShrink: 0, [TOUCH]: { px: 0.25, py: 0.75 } }}
                            aria-expanded={breakdownOpen}
                            aria-label={`${breakdownOpen ? 'Collapse' : 'Expand'} ${breakdown.label} in ${celltype}`}
                            onClick={() =>
                              setCollapsedCellGroups((prev) => ({
                                ...prev,
                                [breakdownKey]: breakdownOpen,
                              }))
                            }
                          >
                            <Icon
                              icon={
                                breakdownOpen
                                  ? 'material-symbols-light:keyboard-arrow-down'
                                  : 'material-symbols-light:chevron-right'
                              }
                              width={18}
                              height={18}
                            />
                          </IconButton>
                        )}
                        {/* controls — kept to the left of the bar */}
                        <Checkbox
                          checked={isVisible}
                          onChange={(e) => handleCellLayerVisibilityChange(idx, e.target.checked)}
                          size="small"
                          sx={{
                            p: 0.25,
                            mr: 0.25,
                            flexShrink: 0,
                            [TOUCH]: { px: 0.375, py: 0.75 },
                          }}
                        />
                        <Box sx={{ display: 'flex', mx: 0.5 }}>
                          <ColorSwatchPicker
                            compact
                            label={`Change ${celltype} color`}
                            color={color}
                            disabled={!isVisible}
                            onColorChange={(newRgb) => {
                              setCellColorOverrides((prev) => ({
                                ...prev,
                                [celltype]: newRgb,
                              }));
                            }}
                          />
                        </Box>
                      </Box>

                      {/* proportion bar — fills the remaining width to the right */}
                      <Box
                        sx={{ height: 22, display: 'flex', minWidth: 0, [TOUCH]: { height: 34 } }}
                      >
                        <ProportionBarRow
                          label={celltype}
                          detail={`(${count.toLocaleString()}) (${pct.toFixed(1)}%)`}
                          widthPct={pct}
                          color={color}
                          dimmed={!isVisible}
                          tooltip={`${celltype} (${count.toLocaleString()} | ${pct.toFixed(1)}%)`}
                          enterDelay={stagger(order) + 60}
                        />
                      </Box>

                      {/* The secondary annotation within this group: a strip of its shares always,
                          the full list when expanded. Not recolorable: only the primary colors
                          cells. The strip is deliberately unlike the primary bar above it:
                          thin, opaque, pill-shaped and cut into gapped segments, with no track
                          or text. */}
                      {breakdown && (
                        <SecondaryBreakdown
                          rows={breakdownRows}
                          total={breakdownTotal}
                          label={breakdown.label}
                          colors={breakdown.colors}
                          dimmed={!isVisible}
                          open={breakdownOpen}
                          showAll={showAllBreakdown}
                          breakdownKey={breakdownKey}
                          onToggleShowAll={toggleShowAll}
                        />
                      )}
                    </Box>
                  );
                };

                if (!shouldGroup) {
                  return groups[0].items.map(({ celltype, idx }, order) =>
                    renderLegendItem(celltype, idx, order),
                  );
                }

                return groups.map(({ parentKey, items }) => (
                  <Box key={parentKey} sx={{ mb: 1.5 }}>
                    <Box
                      role="button"
                      tabIndex={0}
                      aria-expanded={!collapsedCellGroups[parentKey]}
                      aria-label={`${collapsedCellGroups[parentKey] ? 'Expand' : 'Collapse'} ${parentKey}`}
                      onClick={() =>
                        setCollapsedCellGroups((prev) => ({
                          ...prev,
                          [parentKey]: !prev[parentKey],
                        }))
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setCollapsedCellGroups((prev) => ({
                            ...prev,
                            [parentKey]: !prev[parentKey],
                          }));
                        }
                      }}
                      sx={{
                        display: 'flex',
                        alignItems: 'center',
                        cursor: 'pointer',
                        mt: 1,
                        [TOUCH]: { minHeight: 36 },
                      }}
                    >
                      {/* Decorative chevron — the row above is the real toggle control. */}
                      <IconButton size="small" tabIndex={-1} aria-hidden sx={{ p: 0, mr: 0.5 }}>
                        <Icon
                          icon={
                            collapsedCellGroups[parentKey]
                              ? 'material-symbols-light:chevron-right'
                              : 'material-symbols-light:keyboard-arrow-down'
                          }
                          width={20}
                          height={20}
                        />
                      </IconButton>
                      <Typography variant="subtitle2" sx={{ fontWeight: 'bold' }}>
                        {parentKey}{' '}
                        <Box component="span" sx={{ fontWeight: 'normal', opacity: 0.7 }}>
                          ({items.length})
                        </Box>
                      </Typography>
                    </Box>
                    <Box sx={{ borderBottom: 1, borderColor: 'divider', mb: 1 }} />

                    {!collapsedCellGroups[parentKey] &&
                      items.map(({ celltype, idx }, order) =>
                        renderLegendItem(celltype, idx, order),
                      )}
                  </Box>
                ));
              })()}
            </Box>
          </Box>
        )}
    </Box>
  );
}

interface CellsLayerSettingsProps {
  polygonOpacity: number;
  handleOpacityChange: (event: Event, value: number | number[]) => void;
  cellsMenuAlignment: string;
  polygonLineWidth: number;
  setPolygonLineWidth: SetState<number>;
  cellPointSize: number;
  setCellPointSize: SetState<number>;
  polygonResolutionMode: PolygonResolutionModeType;
  handlePolygonResolutionChange: (
    event: React.MouseEvent<HTMLElement>,
    value: string | null,
  ) => void;
  nCells: number;
}

// ---- Cells settings panel (opacity, outline width or point size, resolution) ----
export function CellsLayerSettings({
  polygonOpacity,
  handleOpacityChange,
  cellsMenuAlignment,
  polygonLineWidth,
  setPolygonLineWidth,
  cellPointSize,
  setCellPointSize,
  polygonResolutionMode,
  handlePolygonResolutionChange,
  nCells,
}: CellsLayerSettingsProps) {
  const points = cellsMenuAlignment === 'points';
  return (
    <Box sx={{ p: 1 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', mt: 2 }}>
        <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Opacity</Typography>
        <Slider
          value={polygonOpacity}
          onChange={handleOpacityChange}
          aria-label="Polygon opacity"
          valueLabelDisplay="auto"
          step={0.01}
          min={0}
          max={1}
          sx={{ flexGrow: 1 }}
        />
      </Box>

      {cellsMenuAlignment === 'outline' && (
        <Box sx={{ display: 'flex', alignItems: 'center', mt: 2 }}>
          <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Line width</Typography>
          <Slider
            value={polygonLineWidth}
            onChange={(_, value) => setPolygonLineWidth(value as number)}
            aria-label="Outline line width"
            valueLabelDisplay="auto"
            step={0.5}
            min={0.5}
            max={10}
            sx={{ flexGrow: 1 }}
          />
        </Box>
      )}

      {points && (
        <Box sx={{ display: 'flex', alignItems: 'center', mt: 2 }}>
          <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Point size</Typography>
          <Slider
            value={cellPointSize}
            onChange={(_, value) => setCellPointSize(value as number)}
            aria-label="Cell point size"
            valueLabelDisplay="auto"
            step={0.5}
            min={0.5}
            max={10}
            sx={{ flexGrow: 1 }}
          />
        </Box>
      )}

      {/* Points are cell centers: there are no outline vertices to resolve. */}
      {!points && (
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mt: 2 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mr: 2 }}>
            <Typography sx={{ whiteSpace: 'nowrap' }}>Resolution</Typography>
            <Tooltip
              arrow
              title="Changes the resolution of cell segmentation polygons by subsampling verticies. Low, Medium, and High draw all polygons with corresponding resolutions. Auto adjusts resolution and rendered cells based on current view. Auto is recommended for most users."
            >
              <Box sx={{ display: 'flex', color: 'text.secondary' }}>
                <Icon icon="material-symbols-light:info-outline" width={16} height={16} />
              </Box>
            </Tooltip>
          </Box>
          <ToggleButtonGroup
            color="primary"
            value={polygonResolutionMode as PolygonResolutionModeType}
            exclusive
            onChange={handlePolygonResolutionChange}
            size="small"
          >
            <ToggleButton value="auto">Auto</ToggleButton>
            <ToggleButton value="low">Low</ToggleButton>
            <ToggleButton value="medium">Medium</ToggleButton>
            <ToggleButton value="high">High</ToggleButton>
          </ToggleButtonGroup>
        </Box>
      )}

      {!points && polygonResolutionMode === 'high' && nCells > 500_000 && (
        <Alert severity="warning" sx={{ mt: 2 }}>
          High resolution pinned over 500,000 cells renders every vertex at once and will incur
          significant performance costs. Auto keeps the same detail when zoomed in while drawing
          only the cells in view.
        </Alert>
      )}
    </Box>
  );
}
