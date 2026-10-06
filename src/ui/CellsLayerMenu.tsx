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
  Button,
  IconButton,
  ToggleButtonGroup,
  ToggleButton,
  MenuItem,
} from '@mui/material';
import { Icon } from '@iconify/react';

import type {
  CellAnnotationsColorMapType,
  CellsDataStateType,
  PolygonResolutionModeType,
  PolygonCullStateType,
  binaryPolygonDataType,
  CellAnnotationOptionType,
  SegmentationOption,
} from '../config/types';
import { sumCellCountsOfVisibleGroups } from '../utils/functions';
import CustomLoadingCircle from './Loading';
import ContinuousColorBar from '../components/ContinuousColorBar';
import ValueHistogram from '../components/ValueHistogram';
import { ColorSwatchPicker } from '../components/ColorSwatchPicker';

// Setter shape returned by useCellsLayer's per-dataset state hook.
type SetState<T> = (action: T | ((prev: T) => T)) => void;

interface ViewCellPolygonsAsToggleProps {
  cellsMenuAlignment: string;
  setCellsMenuAlignment?: SetState<string>;
  handleCellsMenuTypeChange: (event: React.MouseEvent<HTMLElement>, newAlignment: string) => void;
}

// Solid / outline toggle for the cell polygons.
function ViewCellPolygonsAsToggle({
  cellsMenuAlignment,
  handleCellsMenuTypeChange,
}: ViewCellPolygonsAsToggleProps) {
  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mt: 2 }}>
        <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>View cells as</Typography>
        <ToggleButtonGroup
          color="primary"
          value={cellsMenuAlignment}
          exclusive
          onChange={handleCellsMenuTypeChange}
          aria-label="Platform"
          size="small"
        >
          <ToggleButton value="solid">Solid</ToggleButton>
          <ToggleButton value="outline">Outline</ToggleButton>
        </ToggleButtonGroup>
      </Box>

      {cellsMenuAlignment === 'solid' ? (
        <Box sx={{ mt: 2, width: 300 }}></Box>
      ) : (
        <Box sx={{ mt: 2, width: 300, mb: 1 }}></Box>
      )}
    </Box>
  );
}

interface CellsLayerMenuProps {
  cellAnnotationDropdownOptions: CellAnnotationOptionType[];
  isLoadingAnnotations: boolean;
  cellsDataState: CellsDataStateType;
  setCellsDataState: SetState<CellsDataStateType>;
  onCellAnnotationSelected?: () => void;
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
  celltypeHierarchy: Record<string, string>;
  cellAnnotationsColorMap: CellAnnotationsColorMapType;
  cellColorOverrides: Record<string, [number, number, number]>;
  setCellColorOverrides: SetState<Record<string, [number, number, number]>>;
  categoryLimitAlert: string | null;
  onDismissCategoryLimitAlert: () => void;
  segmentations: SegmentationOption[];
  selectedSegmentationPath: string | null; // null = the default segmentation
  onSegmentationChange: (path: string | null) => void;
  segmentationAlert: { severity: 'error' | 'warning'; message: string } | null;
}

// Select value standing in for "the default segmentation" (null).
const DEFAULT_SEGMENTATION = '__default__';

// ---- Cells sidebar panel (annotation dropdown, legend, proportion bars) ----
export function CellsLayerMenu({
  cellAnnotationDropdownOptions,
  isLoadingAnnotations,
  cellsDataState,
  setCellsDataState,
  onCellAnnotationSelected,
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
}: CellsLayerMenuProps) {
  return (
    <Box sx={{ p: 1, flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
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
            <MenuItem value={DEFAULT_SEGMENTATION}>Default</MenuItem>
            {segmentations.map((s) => (
              <MenuItem key={s.path} value={s.path}>
                {s.label}
              </MenuItem>
            ))}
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
                slotProps={{
                  // Ensure we spread any top-level slotProps Autocomplete might be passing
                  ...(params as any).slotProps,
                  input: {
                    ...inputBindings,
                    endAdornment: (
                      <React.Fragment>
                        {isLoadingAnnotations ? (
                          <CircularProgress color="inherit" size={20} />
                        ) : null}
                        {inputBindings?.endAdornment}
                      </React.Fragment>
                    ),
                  },
                }}
              />
            );
          }}
          fullWidth
          size="small"
          isOptionEqualToValue={(option, value) => option.value === value.value}
        />
        {categoryLimitAlert && (
          <Alert severity="warning" sx={{ mt: 1 }} onClose={onDismissCategoryLimitAlert}>
            {categoryLimitAlert}
          </Alert>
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

      {!cellsDataState.cellAnnotationsSelection &&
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
        <Box sx={{ mb: 2, flexShrink: 0 }}>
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
          <Box sx={{ mb: 2, flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 1,
                mb: 2,
                flexShrink: 0,
                flexWrap: 'wrap',
              }}
            >
              <Button
                variant="outlined"
                size="small"
                sx={{ cursor: 'pointer' }}
                onClick={handleToggleAllCellLayers}
                startIcon={
                  <Icon
                    icon={
                      Object.values(layerVisibility).every((v) => v)
                        ? 'material-symbols-light:visibility-off-outline'
                        : 'material-symbols-light:visibility-outline'
                    }
                    width={20}
                    height={20}
                  />
                }
              >
                {Object.values(layerVisibility).every((v) => v) ? 'Hide all' : 'Show all'}
              </Button>
              {hasCellGroups && (
                <Button
                  variant="outlined"
                  size="small"
                  sx={{ cursor: 'pointer' }}
                  onClick={handleToggleAllCellGroups}
                  startIcon={
                    <Icon
                      icon={
                        allCellGroupsCollapsed
                          ? 'material-symbols-light:unfold-more'
                          : 'material-symbols-light:unfold-less'
                      }
                      width={20}
                      height={20}
                    />
                  }
                >
                  {allCellGroupsCollapsed ? 'Expand all' : 'Collapse all'}
                </Button>
              )}
            </Box>

            {/* total cell count*/}
            <Box sx={{ display: 'flex', alignItems: 'center', mt: 1, mb: 1, flexShrink: 0 }}>
              <Typography variant="body2" sx={{ fontWeight: 'bold' }}>
                Total cell polygons:{' '}
                {sumCellCountsOfVisibleGroups(
                  cellsDataState.cellAnnotationsCodes,
                  layerVisibility,
                ).toLocaleString()}
              </Typography>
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
                const hierarchyLevels: any = celltypeHierarchy.celltype_hierarchy_levels || [];
                const hierarchyKeys = celltypeHierarchy.keys || {};
                const l1Keys = Object.keys(hierarchyKeys);

                const selectionValue = cellsDataState.cellAnnotationsSelection?.value;
                const isHierarchyLevelSelected = selectionValue
                  ? hierarchyLevels.includes(selectionValue)
                  : false;
                const isPlottingLevel1 = cellsDataState.cellAnnotationsCats.every((cat: string) =>
                  l1Keys.includes(cat),
                );
                const shouldGroup = isHierarchyLevelSelected && !isPlottingLevel1;

                // total across all cell types, for per-row proportion bars
                const totalCells = cellsDataState.cellAnnotationsCats.reduce(
                  (sum: number, _cat: string, i: number) =>
                    sum + (cellsDataState.cellAnnotationsCodes[i]?.length || 0),
                  0,
                );

                const renderLegendItem = (celltype: string, idx: number) => {
                  const color = cellColorOverrides[celltype] ||
                    cellAnnotationsColorMap[celltype] || [128, 128, 128];
                  const positions = cellsDataState.cellAnnotationsCodes[idx];
                  const count = positions ? positions.length : 0;
                  const isVisible = layerVisibility[idx] !== false;
                  const pct = totalCells > 0 ? (count / totalCells) * 100 : 0;
                  const [r, g, b] = color;

                  return (
                    <Box
                      key={celltype}
                      title={`${celltype} (${count.toLocaleString()} | ${pct.toFixed(1)}%)`}
                      sx={{
                        height: 22,
                        mb: 0.25,
                        display: 'flex',
                        alignItems: 'center',
                      }}
                    >
                      {/* controls — kept to the left of the bar */}
                      <Checkbox
                        checked={isVisible}
                        onChange={(e) => handleCellLayerVisibilityChange(idx, e.target.checked)}
                        size="small"
                        sx={{ p: 0.25, mr: 0.25, flexShrink: 0 }}
                      />
                      <ColorSwatchPicker
                        color={color}
                        disabled={!isVisible}
                        iconOnly
                        onColorChange={(newRgb) => {
                          setCellColorOverrides((prev) => ({
                            ...prev,
                            [celltype]: newRgb,
                          }));
                        }}
                      />

                      {/* proportion bar — fills the remaining width to the right */}
                      <Box
                        sx={{
                          position: 'relative',
                          flexGrow: 1,
                          height: '100%',
                          ml: 0.5,
                          borderRadius: 1,
                          overflow: 'hidden',
                          display: 'flex',
                          alignItems: 'center',
                        }}
                      >
                        {/* full-width transparent grey track */}
                        <Box
                          sx={{
                            position: 'absolute',
                            inset: 0,
                            backgroundColor: 'rgba(128,128,128,0.15)',
                          }}
                        />
                        {/* proportion bar growing from the left */}
                        <Box
                          sx={{
                            position: 'absolute',
                            left: 0,
                            top: 0,
                            bottom: 0,
                            width: `${pct}%`,
                            border: `2px solid rgba(${r}, ${g}, ${b}, ${isVisible ? 0.6 : 0.2})`,
                            backgroundColor: `rgba(${r}, ${g}, ${b}, ${isVisible ? 0.6 : 0.2})`,
                          }}
                        />

                        {/* right-justified label overlaid on the bar */}
                        <Typography
                          variant="body2"
                          sx={{
                            position: 'relative',
                            width: '100%',
                            opacity: isVisible ? 1 : 0.5,
                            textAlign: 'right',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            px: 0.75,
                            fontSize: '0.75rem',
                            lineHeight: 1.2,
                          }}
                        >
                          <Box component="span" sx={{ fontWeight: 'bold' }}>
                            {celltype}
                          </Box>{' '}
                          <Box component="span" sx={{ fontSize: '0.9em' }}>
                            ({count.toLocaleString()}) ({pct.toFixed(1)}%)
                          </Box>
                        </Typography>
                      </Box>
                    </Box>
                  );
                };

                const countForIdx = (i: number) =>
                  cellsDataState.cellAnnotationsCodes[i]?.length || 0;

                if (!shouldGroup) {
                  return cellsDataState.cellAnnotationsCats
                    .map((celltype: string, idx: number) => ({ celltype, idx }))
                    .sort((a, b) => countForIdx(b.idx) - countForIdx(a.idx))
                    .map(({ celltype, idx }) => renderLegendItem(celltype, idx));
                }

                const groupedItems: Record<string, { celltype: string; idx: number }[]> = {};

                // Level names vary per dataset (e.g. label_L2/label_L3 or
                // label_coarse/label_medium/label_fine), so match catName against
                // any child-level array under each top-level parent.
                const getParentL1 = (catName: string) => {
                  for (const [l1, levels] of Object.entries(
                    hierarchyKeys as Record<string, Record<string, string[]>>,
                  )) {
                    for (const values of Object.values(levels)) {
                      if (Array.isArray(values) && values.includes(catName)) {
                        return l1;
                      }
                    }
                  }
                  return catName;
                };

                cellsDataState.cellAnnotationsCats.forEach((celltype: string, idx: number) => {
                  const parent = getParentL1(celltype);
                  if (!groupedItems[parent]) {
                    groupedItems[parent] = [];
                  }
                  groupedItems[parent].push({ celltype, idx });
                });

                return Object.keys(groupedItems)
                  .sort((a, b) => {
                    const aIdx = l1Keys.indexOf(a);
                    const bIdx = l1Keys.indexOf(b);
                    if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx;
                    if (aIdx !== -1) return -1;
                    if (bIdx !== -1) return 1;
                    return a.localeCompare(b);
                  })
                  .map((parentKey) => (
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
                        sx={{ display: 'flex', alignItems: 'center', cursor: 'pointer', mt: 1 }}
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
                            ({groupedItems[parentKey].length})
                          </Box>
                        </Typography>
                      </Box>
                      <Box sx={{ borderBottom: 1, borderColor: 'divider', mb: 1 }} />

                      {!collapsedCellGroups[parentKey] &&
                        groupedItems[parentKey]
                          .slice()
                          .sort((a, b) => countForIdx(b.idx) - countForIdx(a.idx))
                          .map(({ celltype, idx }) => renderLegendItem(celltype, idx))}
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
  setCellsMenuAlignment: SetState<string>;
  handleCellsMenuTypeChange: (event: React.MouseEvent<HTMLElement>, newAlignment: string) => void;
  polygonLineWidth: number;
  setPolygonLineWidth: SetState<number>;
  polygonResolutionMode: PolygonResolutionModeType;
  handlePolygonResolutionChange: (
    event: React.MouseEvent<HTMLElement>,
    value: string | null,
  ) => void;
  cullState: PolygonCullStateType | null;
  renderedPolygonCount: number;
  nCells: number;
  flattenOutlineToFill: boolean;
}

// ---- Cells settings panel (opacity, solid/outline, resolution) ----
export function CellsLayerSettings({
  polygonOpacity,
  handleOpacityChange,
  cellsMenuAlignment,
  setCellsMenuAlignment,
  handleCellsMenuTypeChange,
  polygonLineWidth,
  setPolygonLineWidth,
  polygonResolutionMode,
  handlePolygonResolutionChange,
  cullState,
  renderedPolygonCount,
  nCells,
  flattenOutlineToFill,
}: CellsLayerSettingsProps) {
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

      <ViewCellPolygonsAsToggle
        cellsMenuAlignment={cellsMenuAlignment}
        setCellsMenuAlignment={setCellsMenuAlignment}
        handleCellsMenuTypeChange={handleCellsMenuTypeChange}
      />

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

      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mt: 2 }}>
        <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Resolution</Typography>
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

      <Typography variant="caption" sx={{ display: 'block', mt: 1, opacity: 0.7 }}>
        {polygonResolutionMode === 'auto'
          ? `Vertex detail follows the zoom level — currently ${cullState?.level ?? '…'}. ` +
            (cullState?.bounds
              ? `Only cells in view are drawn (${renderedPolygonCount.toLocaleString()} of ${nCells.toLocaleString()}).`
              : `All ${nCells.toLocaleString()} cells are drawn.`) +
            (flattenOutlineToFill && cellsMenuAlignment === 'outline'
              ? ' Outlines are drawn filled at this zoom, where a cell is only a few pixels wide.'
              : '')
          : `Pinned: all ${nCells.toLocaleString()} cells are drawn at this detail, unchanged by zoom.`}
      </Typography>

      {polygonResolutionMode === 'high' && nCells > 500_000 && (
        <Alert severity="warning" sx={{ mt: 2 }}>
          High resolution pinned over 500,000 cells renders every vertex at once and will incur
          significant performance costs. Auto keeps the same detail when zoomed in while drawing
          only the cells in view.
        </Alert>
      )}
    </Box>
  );
}
