import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import * as zarr from 'zarrita';

// ui imports
import {
  Box, Typography, Slider, CircularProgress, Alert, Autocomplete, TextField,
  Checkbox, Button, IconButton, Tooltip, Badge, FormControlLabel, ToggleButtonGroup, ToggleButton
} from '@mui/material';
import CloseIcon from "@mui/icons-material/Close";
import { Icon } from '@iconify/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import CssBaseline from '@mui/material/CssBaseline';

// data layer imports
import { SolidPolygonLayer, PathLayer } from '@deck.gl/layers';
import type { Deck } from "@deck.gl/core";
import PictureInPictureViewer from './customViv'
import { getChannelStats, loadOmeTiff, loadOmeZarr } from '@hms-dbmi/viv';

import { OrthographicViewport } from "@deck.gl/core";

// local imports
import type {
  AppProps, TiffConfig, Channel, Contrast, CellAnnotationsColorMapType, CellsDataStateType, PolygonResolutionLevelType,
  binaryPolygonDataType, ActiveSelectionType, OmeTiffDataType, ChannelStateType, CellAnnotationOptionType,
  PolygonPickingInfo
} from '../config/types';
import { useDatssetInfo, useOMEZarrConfig, usePolygonData } from './dataLoaders';
import { useTranscriptsLayer } from './transcriptsLayer';
import {
  APP_VERSION, ROOT_URL, HEADER_HEIGHT, ICON_HEIGHT, ICON_WIDTH,
  TRANSCRIPT_COLORS, ANNOTATION_COLORS, contrastSliderMin, contrastSliderMax, polygonResolutionOptions, omeTiffScaleFactor,
  HIDDEN_CELL_ANNOTATION_FIELDS
} from '../config/constants';
import { separateGroups, sumCellCountsOfVisibleGroups, getPolygonInfoFromZarr, formatScaleBarDistance, valueToViridis, formatContinuousValue } from '../utils/functions';
import HeaderBar, { PulsingText } from '../ui/header';
import CustomLoadingCircle from '../ui/loading'
import DatasetInfoDisplay from './info'
import SizeLegend from './SizeLegend'
import MultiTissueLandingPage from './MultiTissueLandingPage'
import ContinuousColorBar from '../ui/ContinuousColorBar'
import ValueHistogram from '../ui/ValueHistogram'
import ViewCellPolygonsAsToggle from '../ui/cellsLayerMenu'
import { getPolygonTooltip } from '../utils/functions'
import { handleImageDownload } from './imageSaver'

import DeckGL from '@deck.gl/react';
import {
  MultiscaleImageLayer,
  DetailView,
  OverviewView,
  getDefaultInitialViewState,
  ColorPaletteExtension
} from '@hms-dbmi/viv';
import { ColorSwatchPicker } from './ColorSwatchPicker';

// initialize polygon worker
const polygonWorker = new Worker(new URL('../workers/polygons.worker.ts', import.meta.url), {
  type: 'module'
});

// --- custom hook to persist state automatically by dataset UUID ---
function usePerDatasetState<T>(uuid: string | null, initialValue: T) {
  const [stateMap, setStateMap] = useState<Record<string, T>>({});
  const initRef = useRef(initialValue); // cache initial value to prevent reference loops

  // get current value from map, or fallback to the initial value
  const value = (uuid && stateMap[uuid] !== undefined) ? stateMap[uuid] : initRef.current;

  const setValue = useCallback((action: T | ((prev: T) => T)) => {
    if (!uuid) return;
    setStateMap(prevMap => {
      const prevVal = prevMap[uuid] !== undefined ? prevMap[uuid] : initRef.current;
      const nextVal = typeof action === 'function' ? (action as Function)(prevVal) : action;
      return { ...prevMap, [uuid]: nextVal };
    });
  }, [uuid]);

  return [value, setValue] as const;
}

// main app component
const App: React.FC<AppProps> = ({ }) => {

  const renderCountRef = useRef(0);
  useEffect(() => {
    renderCountRef.current += 1;
    console.log(`>>>>> RENDER #${renderCountRef.current}`);
  });

  const deckRef = useRef<{ deck: typeof Deck }>(null);

  const [selectedDatasetUUID, setSelectedDatasetUUID] = useState<string | null>(null);

  const getSystemTheme = () =>
    window.matchMedia &&
      window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';

  const [mode, setMode] = useState<'light' | 'dark'>(getSystemTheme());

  useEffect(() => {
    const listener = (e: MediaQueryListEvent) => {
      setMode(e.matches ? 'dark' : 'light');
    };
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', listener);
    return () => {
      media.removeEventListener('change', listener);
    };
  }, []);

  const theme = useMemo(() => createTheme({
    palette: { mode },
    typography: {
      fontFamily: '"AllenInstitutePlusText", "Roboto", "Helvetica", "Arial", sans-serif',
    }
  }), [mode]);

  const [sidebarVisible, setSidebarVisible] = useState(true);
  const [activeSection, setActiveSection] = useState<ActiveSelectionType>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // collapsed state for hierarchical cell-type parent (L1) groups, keyed by parent label
  const [collapsedCellGroups, setCollapsedCellGroups] = useState<Record<string, boolean>>({});

  const { datasetInfo, datasetTranscriptsInfo, datasetGenePanelInfo, datasetConfig } = useDatssetInfo(selectedDatasetUUID);

  // Current tissue's manifest entry (tissueID + filterableMetadata), used to
  // name downloaded images.
  const [tissueManifestEntry, setTissueManifestEntry] = useState<{
    tissueID?: string;
    filterableMetadata?: Record<string, string | string[]>;
  } | null>(null);

  useEffect(() => {
    if (!selectedDatasetUUID) {
      setTissueManifestEntry(null);
      return;
    }
    let cancelled = false;
    fetch(`${ROOT_URL}/tissue-set-manifest.json`)
      .then(res => res.json())
      .then(data => { if (!cancelled) setTissueManifestEntry(data?.[selectedDatasetUUID] ?? null); })
      .catch(err => console.warn('Failed to load tissue-set-manifest.json for image filename', err));
    return () => { cancelled = true; };
  }, [selectedDatasetUUID]);

  const [tooltipContent, setTooltipContent] = useState<React.ReactNode>(null);
  const [tooltipPos, setTooltipPos] = useState({ x: 0, y: 0 });

  const initialDataVisibility = {
    tissue: true,
    cells: true,
    transcripts: true,
  };

  const [dataVisibility, setDataVisibility] = usePerDatasetState<Record<string, boolean>>(selectedDatasetUUID, initialDataVisibility);
  const [tissueLayerVisible, setTissueLayerVisible] = usePerDatasetState<boolean>(selectedDatasetUUID, true);
  const [cellsLayerVisible, setCellsLayerVisible] = usePerDatasetState<boolean>(selectedDatasetUUID, true);

  const [channelColorOverrides, setChannelColorOverrides] = usePerDatasetState<Record<number, [number, number, number]>>(selectedDatasetUUID, {});

  const handleDataVisibility = useCallback((key: string, checked: boolean) => {
    if (key === 'tissue') {
      setTissueLayerVisible(checked);
    } else if (key === 'cells') {
      setCellsLayerVisible(checked);
    }
    setDataVisibility(prev => ({ ...prev, [key]: checked }));
  }, [setDataVisibility, setTissueLayerVisible, setCellsLayerVisible]);

  const [loader, setLoader] = useState<OmeTiffDataType | null>(null);
  const { omeTiffConfig } = useOMEZarrConfig(loader);
  const [viewState, setViewState] = useState<any>(null);

  const extensions = useMemo(() => [new ColorPaletteExtension()], []);

  useEffect(() => {
    if (!selectedDatasetUUID) return;
    let mounted = true;

    const zarrUrl = `${ROOT_URL}/${selectedDatasetUUID}-spatial-viz.zarr/0/`;

    loadOmeZarr(zarrUrl, { type: 'multiscales' })
      .then((loader: any) => {
        if (!mounted) return;
        setLoader(loader);

        if (loader && loader.data) {
          const defaultViewState = getDefaultInitialViewState(loader.data, { height: window.innerHeight, width: window.innerWidth }, 0.5) as any;
          setViewState({
            detail: { ...defaultViewState, id: 'detail' },
            overview: { ...defaultViewState, id: 'overview', zoom: defaultViewState.zoom - 2.5 }
          });
        }
      })
      .catch(console.error);

    return () => { mounted = false; };
  }, [selectedDatasetUUID]);

  const boundingBoxLayer = useMemo(() => {
    if (!viewState?.detail) return null;

    const viewport = new OrthographicViewport({
      ...viewState.detail,
      width: window.innerWidth,
      height: window.innerHeight,
    });

    const tl = viewport.unproject([0, 0]);
    const tr = viewport.unproject([window.innerWidth, 0]);
    const br = viewport.unproject([window.innerWidth, window.innerHeight]);
    const bl = viewport.unproject([0, window.innerHeight]);

    return new PathLayer({
      id: 'minimap-bounding-box',
      data: [{ path: [tl, tr, br, bl, tl] }],
      getPath: (d: any) => d.path,
      getColor: [255, 0, 0, 255],
      getWidth: 2,
      widthUnits: 'pixels',
      updateTriggers: {
        getPath: [viewState.detail]
      }
    });
  }, [viewState]);

  // On-screen size of the minimap (OverviewView) box, so we can draw a border
  // around the whole box. Mirrors viv's sizing: the longer side is clamped to
  // 200px and the shorter side scales by the image aspect ratio.
  const minimapBox = useMemo(() => {
    const shape = loader?.data?.[0]?.shape;
    if (!shape || shape.length < 2) return null;
    const rasterWidth = shape[shape.length - 1];
    const rasterHeight = shape[shape.length - 2];
    if (!rasterWidth || !rasterHeight) return null;
    const MAX = 200;
    return rasterWidth >= rasterHeight
      ? { width: MAX, height: MAX * (rasterHeight / rasterWidth) }
      : { width: MAX * (rasterWidth / rasterHeight), height: MAX };
  }, [loader]);

  const [channelVisibility, setChannelVisibility] = usePerDatasetState<Record<number, boolean>>(selectedDatasetUUID, {});
  const [channelContrast, setChannelContrast] = usePerDatasetState<Record<number, [number, number]>>(selectedDatasetUUID, {});

  useEffect(() => {
    if (omeTiffConfig?.channels) {
      setChannelVisibility(prev => {
        if (Object.keys(prev).length > 0) return prev;
        const initialVis: Record<number, boolean> = {};
        omeTiffConfig.channels.forEach((ch: Channel) => initialVis[ch.channel_number] = true);
        return initialVis;
      });

      setChannelContrast(prev => {
        if (Object.keys(prev).length > 0) return prev;
        const initialContrast: Record<number, [number, number]> = {};
        omeTiffConfig.channels.forEach((ch: Channel) => {
          initialContrast[ch.channel_number] = [ch.contrast.defaultLower, ch.contrast.defaultUpper];
        });
        return initialContrast;
      });
    }
  }, [omeTiffConfig, setChannelVisibility, setChannelContrast]);

  const imageChannelProps = useMemo(() => {
    if (!omeTiffConfig?.channels) {
      return { selections: [], colors: [], contrastLimits: [], channelsVisible: [] };
    }

    return {
      selections: omeTiffConfig?.channels?.map((ch: Channel) => ({
        z: 0, t: 0, c: ch.channel_number
      })),
      colors: omeTiffConfig?.channels?.map((ch: Channel) =>
        channelColorOverrides[ch.channel_number] || ch.color
      ),
      contrastLimits: omeTiffConfig?.channels?.map((ch: Channel) =>
        channelContrast[ch.channel_number] || [ch.contrast.defaultLower, ch.contrast.defaultUpper]
      ),
      channelsVisible: omeTiffConfig?.channels?.map((ch: Channel) =>
        channelVisibility[ch.channel_number] ?? true
      ),
    };
  }, [omeTiffConfig, channelContrast, channelVisibility, channelColorOverrides]);

  const [isLoadingPolygonAnnotations, setIsLoadingPolygonAnnotations] = useState(false);
  const [celltypeHierarchy, setCelltypeHierarchy] = useState<Record<string, string>>({});

  const [cellAnnotationsColorMap, setCellAnnotationsColorMap] = usePerDatasetState<CellAnnotationsColorMapType>(selectedDatasetUUID, {});
  const [cellsDataState, setCellsDataState] = usePerDatasetState<CellsDataStateType>(selectedDatasetUUID, {
    cellAnnotationsSelection: null,
    cellAnnotationsCodes: {},
    cellAnnotationsCats: [],
    annotationType: 'categorical',
    continuousValues: null,
    continuousRange: null,
  });

  const [polygonOpacity, setPolygonOpacity] = usePerDatasetState<number>(selectedDatasetUUID, 0.75);
  const [layerVisibility, setLayerVisibility] = usePerDatasetState<Record<number, boolean>>(selectedDatasetUUID, {});
  const [cellsMenuAlignment, setCellsMenuAlignment] = usePerDatasetState<string>(selectedDatasetUUID, 'solid');
  const [polygonResolutionLevel, setPolygonResolutionLevel] = usePerDatasetState<PolygonResolutionLevelType>(selectedDatasetUUID, "medium");

  const [selectedPolygonIndex, setSelectedPolygonIndex] = useState<number | null>(null);

  const { obsKeysForPlottingAnnotations, polygonOffset, polygonCoords, loading: polygonLoading, error: polygonError } = usePolygonData(ROOT_URL, selectedDatasetUUID);

  // Total number of cells for this dataset, derived from the flattened polygon
  // vertex array (length / per-cell stride).
  const nCells = useMemo(
    () => (polygonCoords && polygonOffset ? Math.round(polygonCoords.length / polygonOffset) : 0),
    [polygonCoords, polygonOffset]
  );

  // Default the cell-polygon resolution from the cell count, once per dataset:
  // <100k -> high, 100k–1M -> medium, >1M -> low. Manual changes are preserved
  // (per-dataset state), and switching datasets keeps each dataset's own value.
  const resolutionDefaultedRef = useRef<Set<string>>(new Set());
  const lastPolygonCoordsRef = useRef<Float32Array | null>(null);
  useEffect(() => {
    // Only act when polygonCoords actually changes to THIS dataset's data —
    // not when selectedDatasetUUID changes while the previous dataset's polygons
    // are still loaded (which would mis-default using the stale cell count).
    if (polygonCoords === lastPolygonCoordsRef.current) return;
    lastPolygonCoordsRef.current = polygonCoords;

    if (!selectedDatasetUUID || !polygonOffset) return;
    const n = Math.round(polygonCoords.length / polygonOffset);
    if (n <= 0) return;
    if (resolutionDefaultedRef.current.has(selectedDatasetUUID)) return;

    const level: PolygonResolutionLevelType =
      n > 1_000_000 ? 'low' : n >= 100_000 ? 'medium' : 'high';
    setPolygonResolutionLevel(level);
    resolutionDefaultedRef.current.add(selectedDatasetUUID);
  }, [polygonCoords, polygonOffset, selectedDatasetUUID, setPolygonResolutionLevel]);

  const [cellAnnotationDropdownOptions, setCellAnnotationDropdownOptions] = useState<CellAnnotationOptionType[]>([]);
  const [isLoadingAnnotations, setIsLoadingAnnotations] = useState<boolean>(false);

  const [cellColorOverrides, setCellColorOverrides] = usePerDatasetState<Record<string, [number, number, number]>>(selectedDatasetUUID, {});

  useEffect(() => {
    if (!selectedDatasetUUID) return;

    let isMounted = true;
    const fetchAnnotationDropdownOptions = async () => {
      setIsLoadingAnnotations(true);

      try {
        const store = new zarr.FetchStore(`${ROOT_URL}/${selectedDatasetUUID}-spatial-viz.zarr/cells/`);
        const obsAttrs = await zarr.open(store, { kind: 'group' });
        const attrs = obsAttrs.attrs as Record<string, any>;
        const options = attrs['annotation_dropdown_options'] || [];
        const hierarchy = attrs['celltype_hierarchy'] || {};

        if (isMounted) {
          const formattedOptions = options
            .filter((cat: string) => !HIDDEN_CELL_ANNOTATION_FIELDS.includes(cat))
            .map((cat: string) => ({
              label: cat, value: cat,
            }));

          setCellAnnotationDropdownOptions(formattedOptions);
          setCelltypeHierarchy(hierarchy);
        }
      } catch (error) {
        console.error("Failed to load cell annotations from Zarr:", error);
        if (isMounted) setCellAnnotationDropdownOptions([]);
      } finally {
        if (isMounted) setIsLoadingAnnotations(false);
      }
    };

    fetchAnnotationDropdownOptions();
    return () => { isMounted = false; };
  }, [selectedDatasetUUID]);

  const handleOpacityChange = useCallback((event: Event, value: number | number[]) => {
    setPolygonOpacity(value as number);
  }, [setPolygonOpacity]);

  const handlePolygonResolutionChange = useCallback(
    (_event: React.MouseEvent<HTMLElement>, value: string | null) => {
      if (value !== null) {
        setPolygonResolutionLevel(value as PolygonResolutionLevelType);
      }
    },
    [setPolygonResolutionLevel]
  );

  const handleCellLayerVisibilityChange = useCallback((layerIndex: number, visible: boolean) => {
    setLayerVisibility(prev => ({
      ...prev, [layerIndex]: visible
    }));
  }, [setLayerVisibility]);

  const handleToggleAllCellLayers = useCallback(() => {
    const allVisible = Object.values(layerVisibility).every(visible => visible);
    const newVisibility: Record<number, boolean> = {};
    cellsDataState.cellAnnotationsCats.forEach((_, idx) => {
      newVisibility[idx] = !allVisible;
    });
    setLayerVisibility(newVisibility);
  }, [layerVisibility, cellsDataState, setLayerVisibility]);

  const handleCellsMenuTypeChange = (
    event: React.MouseEvent<HTMLElement>, newAlignment: string,
  ) => {
    if (newAlignment !== null) setCellsMenuAlignment(newAlignment);
  };

  const handleCellAnnotationsChange = async (event: React.SyntheticEvent, selectedKey: string) => {
    setIsLoadingPolygonAnnotations(true);
    try {
      let cats: string[] = [];
      let codeData: Uint8Array = new Uint8Array();

      if (selectedKey !== 'None') {
        // Detect categorical vs continuous: categorical obs columns are zarr
        // groups whose attrs contain `categories`; continuous columns are plain
        // numeric arrays (group-open throws / no categories).
        let attrs: Record<string, any> = {};
        let isCategorical = false;
        try {
          const obsStore = new zarr.FetchStore(`${ROOT_URL}/${selectedDatasetUUID}-spatial-viz.zarr/cells/obs/${selectedKey}/`);
          const obsAttrs = await zarr.open(obsStore, { kind: 'group' });
          attrs = obsAttrs.attrs as Record<string, any>;
          isCategorical = Array.isArray(attrs['categories']);
        } catch {
          isCategorical = false;
        }

        if (!isCategorical) {
          // --- CONTINUOUS PATH ---
          const valStore = new zarr.FetchStore(`${ROOT_URL}/${selectedDatasetUUID}-spatial-viz.zarr/cells/obs/${selectedKey}/`);
          const valArr = await zarr.open(valStore, { kind: 'array' });
          const valChunk = await zarr.get(valArr);
          const values = new Float32Array(valChunk.data as ArrayLike<number>);

          let min = Infinity;
          let max = -Infinity;
          for (let i = 0; i < values.length; i++) {
            const v = values[i];
            if (Number.isFinite(v)) {
              if (v < min) min = v;
              if (v > max) max = v;
            }
          }

          // Single in-order group so the worker preserves cell order
          // (polygon index === cell index) for per-cell coloring.
          const inOrderIndices: number[] = new Array(values.length);
          for (let i = 0; i < values.length; i++) inOrderIndices[i] = i;

          setCellsDataState({
            cellAnnotationsSelection: { label: selectedKey, value: selectedKey },
            cellAnnotationsCodes: { 0: inOrderIndices },
            cellAnnotationsCats: [selectedKey],
            annotationType: 'continuous',
            continuousValues: values,
            continuousRange: [min, max],
          });
          return;
        }

        cats = attrs['categories'];

        const codeStore = new zarr.FetchStore(`${ROOT_URL}/${selectedDatasetUUID}-spatial-viz.zarr/cells/obs/${selectedKey}/codes/`);
        const codeArrZarr = await zarr.open(codeStore, { kind: 'array' });
        const codes = await zarr.get(codeArrZarr);
        codeData = codes.data as Uint8Array;

      } else {
        const obsStore = new zarr.FetchStore(`${ROOT_URL}/${selectedDatasetUUID}-spatial-viz.zarr/cells/`);
        const obsAttrs = await zarr.open(obsStore, { kind: 'group' });
        const attrs = obsAttrs.attrs as Record<string, any>;
        cats = ['All cells'];
        codeData = new Uint8Array(attrs['number_cells']);
      }

      const separatedCellAnnotationsCodes = separateGroups(codeData);

      setCellsDataState({
        cellAnnotationsSelection: { label: selectedKey, value: selectedKey },
        cellAnnotationsCodes: separatedCellAnnotationsCodes,
        cellAnnotationsCats: cats,
        annotationType: 'categorical',
        continuousValues: null,
        continuousRange: null,
      });

      const cellColorMap = {} as Record<string, [number, number, number]>
      const cellKeys = Object.keys(separatedCellAnnotationsCodes) as string[]
      let i = 0;
      for (const key of cellKeys) {
        cellColorMap[cats[i]] = ANNOTATION_COLORS[i];
        i++;
      }
      setCellAnnotationsColorMap(cellColorMap)

    } catch (error) {
      console.error('Failed to fetch cell annotation data:', error);
    }
  };

  const [binaryPolygonData, setBinaryPolygonData] = useState<binaryPolygonDataType | null>(null);
  const polygonWorkerRef = useRef<Worker | null>(null);

  useEffect(() => {
    if (cellsDataState.cellAnnotationsCats.length > 0) {
      setLayerVisibility(prev => {
        const next = { ...prev };
        let hasChanges = false;

        cellsDataState.cellAnnotationsCats.forEach((_, index) => {
          if (next[index] === undefined) {
            next[index] = true;
            hasChanges = true;
          }
        });

        return hasChanges ? next : prev;
      });
    }
  }, [cellsDataState.cellAnnotationsCats, setLayerVisibility]);

  useEffect(() => {
    polygonWorkerRef.current = polygonWorker;

    polygonWorker.onmessage = (event) => {
      const { type, payload } = event.data;
      if (type === 'SUCCESS') {
        setBinaryPolygonData(payload);
        setIsLoadingPolygonAnnotations(false);
      }
      else if (type === 'ERROR') {
        console.error('Polygon Worker Error:', payload);
        setIsLoadingPolygonAnnotations(false);
      }
    };

    polygonWorker.onerror = (err) => {
      console.error('Polygon Worker encountered an error:', err);
      setIsLoadingPolygonAnnotations(false);
    }

    return () => {
      polygonWorker.terminate();
      polygonWorkerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!polygonCoords || !cellsDataState?.cellAnnotationsCodes || !polygonWorkerRef.current) return;
    const resolution = polygonResolutionOptions[polygonResolutionLevel];
    setIsLoadingPolygonAnnotations(true);

    polygonWorkerRef.current.postMessage({
      polygonCoords,
      polygonOffset,
      resolutionLevel: resolution,
      separatedCellAnnotationsCodes: cellsDataState.cellAnnotationsCodes
    });
  }, [polygonCoords, polygonOffset, polygonResolutionLevel, cellsDataState?.cellAnnotationsCodes]);


  // Per-cell viridis RGB lookup (packed) for continuous annotations.
  const continuousCellColors = useMemo(() => {
    if (cellsDataState.annotationType !== 'continuous' || !cellsDataState.continuousValues || !cellsDataState.continuousRange) {
      return null;
    }
    const vals = cellsDataState.continuousValues;
    const [min, max] = cellsDataState.continuousRange;
    const out = new Uint8Array(vals.length * 3);
    for (let i = 0; i < vals.length; i++) {
      const [r, g, b] = valueToViridis(vals[i], min, max);
      out[i * 3] = r;
      out[i * 3 + 1] = g;
      out[i * 3 + 2] = b;
    }
    return out;
  }, [cellsDataState.annotationType, cellsDataState.continuousValues, cellsDataState.continuousRange]);

  const polygonLayers = useMemo(() => {
    if (!binaryPolygonData || !cellsDataState || !cellsDataState.cellAnnotationsSelection) return [];

    const { cellAnnotationsCats } = cellsDataState;
    const layers = [];

    // --- CONTINUOUS PATH: one layer over all cells, per-cell viridis color ---
    if (cellsDataState.annotationType === 'continuous' && continuousCellColors && binaryPolygonData['0']) {
      const colors = continuousCellColors;
      const { positions, startIndices, length } = binaryPolygonData['0'];
      const getContinuousColor = (_: unknown, info: { index: number }): [number, number, number] => {
        const o = info.index * 3;
        if (o + 2 >= colors.length) return [128, 128, 128];
        return [colors[o], colors[o + 1], colors[o + 2]];
      };

      const continuousValues = cellsDataState.continuousValues;
      const continuousLabel = cellsDataState.cellAnnotationsSelection?.label ?? '';
      const getContinuousTooltipText = (info: { index: number }): string => {
        const v = continuousValues ? continuousValues[info.index] : NaN;
        return `${continuousLabel}: ${formatContinuousValue(v)}`;
      };

      if (cellsMenuAlignment === 'solid') {
        layers.push(new SolidPolygonLayer({
          id: 'cells-continuous',
          data: { length, startIndices, attributes: { getPolygon: { value: positions, size: 2 } } },
          visible: cellsLayerVisible,
          //@ts-ignore - function accessor with binary data is supported (index = polygon index)
          getLineColor: getContinuousColor,
          //@ts-ignore
          getFillColor: getContinuousColor,
          opacity: polygonOpacity,
          filled: true,
          positionFormat: 'XY',
          pickable: true,
          _normalize: false,
          autoHighlight: true,
          useDevicePixels: false,
          //@ts-ignore
          onHover: (info: PolygonPickingInfo) => getPolygonTooltip(info, getContinuousTooltipText(info)),
          updateTriggers: { getFillColor: [colors], getLineColor: [colors] },
        }));
      } else {
        layers.push(new PathLayer({
          id: 'cells-continuous-outline',
          data: { length, startIndices, attributes: { getPath: { value: positions, size: 2 } } },
          _pathType: 'open',
          visible: cellsLayerVisible,
          //@ts-ignore
          getColor: getContinuousColor,
          widthMinPixels: 0.5,
          widthMaxPixels: 5,
          widthScale: 2,
          getWidth: 3,
          opacity: polygonOpacity,
          jointRounded: false,
          miterLimit: 0,
          pickable: true,
          autoHighlight: true,
          //@ts-ignore
          onHover: (info: PolygonPickingInfo) => getPolygonTooltip(info, getContinuousTooltipText(info)),
          updateTriggers: { getColor: [colors] },
        }));
      }
      return layers;
    }

    for (const key in binaryPolygonData) {
      const keyInt = parseInt(key);
      if (layerVisibility[keyInt] === false) continue;

      const annotationValue = cellAnnotationsCats[keyInt]
      const fillColor = cellColorOverrides[annotationValue] || cellAnnotationsColorMap[annotationValue] || [128, 128, 128];
      const dataKey = key as keyof typeof binaryPolygonData
      const { positions, startIndices, length } = binaryPolygonData[dataKey];

      if (cellsMenuAlignment === 'solid') {
        layers.push(new SolidPolygonLayer({
          id: annotationValue,
          data: {
            length: length,
            startIndices: startIndices,
            attributes: { getPolygon: { value: positions, size: 2 } }
          },
          visible: cellsLayerVisible,
          getLineColor: fillColor,
          getFillColor: fillColor,
          opacity: polygonOpacity,
          filled: (cellsMenuAlignment === 'solid'),
          positionFormat: 'XY',
          pickable: true,
          _normalize: false,
          autoHighlight: true,
          useDevicePixels: false,
          //@ts-ignore
          onHover: (info: PolygonPickingInfo) => getPolygonTooltip(info),
          updateTriggers: { getColor: [fillColor] },
        }));

      } else {
        layers.push(new PathLayer({
          id: `${annotationValue}-outline`,
          data: {
            length: length,
            startIndices: startIndices,
            attributes: { getPath: { value: positions, size: 2 } }
          },
          _pathType: 'open',
          visible: cellsLayerVisible,
          getColor: fillColor,
          widthMinPixels: 0.5,
          widthMaxPixels: 5,
          widthScale: 2,
          getWidth: 3,
          opacity: polygonOpacity,
          jointRounded: false,
          miterLimit: 0,
          pickable: true,
          autoHighlight: true,
          //@ts-ignore
          onHover: (info: PolygonPickingInfo) => getPolygonTooltip(info),
          updateTriggers: { getColor: [fillColor] }
        }));
      }
    }

    return layers;
  }, [binaryPolygonData, layerVisibility, polygonOpacity, cellsMenuAlignment, cellsLayerVisible, cellAnnotationsColorMap, cellColorOverrides, continuousCellColors, cellsDataState.annotationType]);

  const {
    layers: transcriptLayers,
    renderControls: renderTranscriptControls,
    renderSettings: renderTranscriptSettings,
    isAvailable: transcriptsAvailable,
    selection: transcriptSelection,
    colorMap: transcriptColorMap,
    viewType: transcriptsViewType,
    countRange: transcriptHeatmapCountRange,
    isLoading: transcriptsLoading,
    pairedTranscripts: pairedTranscripts
  } = useTranscriptsLayer(dataVisibility.transcripts, selectedDatasetUUID);

  const layers = useMemo(() => {
    const layerArray = [];
    if (polygonLayers) {
      if (Array.isArray(polygonLayers)) layerArray.push(...polygonLayers);
      else layerArray.push(polygonLayers);
    }
    if (transcriptLayers) {
      if (Array.isArray(transcriptLayers)) layerArray.push(...transcriptLayers);
      else layerArray.push(transcriptLayers);
    }
    return layerArray;
  }, [polygonLayers, transcriptLayers]);

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <HeaderBar theme={theme} mode={mode} setMode={setMode} datasetConfig={datasetConfig} isTissueSelected={!!selectedDatasetUUID} />

      {!selectedDatasetUUID ? (
        <MultiTissueLandingPage mode={mode} onSelectTissue={setSelectedDatasetUUID} />
      ) : polygonLoading || !loader || !viewState ? (
        <Box sx={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: 'center',
          gap: 2,
          height: `calc(100vh - ${HEADER_HEIGHT}px)`,
          backgroundColor: theme.palette.background.default
        }}>
          <CircularProgress />
          <Typography variant="h6">
            <PulsingText>loading data...</PulsingText>
          </Typography>
        </Box>
      ) : (
        <Box sx={{ position: 'relative', width: '100vw', height: `calc(100vh - ${HEADER_HEIGHT}px)` }}>
          <Box sx={{
            position: 'absolute',
            top: 0,
            left: 0,
            zIndex: 1000,
            width: HEADER_HEIGHT,
            height: 'calc(100vh - 32px)',
            backgroundColor: theme.palette.background.paper,
            borderRight: `1px solid ${theme.palette.divider}`,
            boxShadow: 3,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            py: 0,
            gap: 0,
          }}>

            <Tooltip title="Return to tissue selection screen" placement="right" arrow>
              <IconButton
                onClick={() => {
                  setSelectedDatasetUUID(null);
                  setActiveSection(null);
                  setLoader(null);
                  setViewState(null);
                  setBinaryPolygonData(null);
                }}
                sx={{
                  width: HEADER_HEIGHT,
                  height: 48,
                  borderRadius: 0,
                  backgroundColor: "transparent",
                  color: theme.palette.text.primary,
                  '&:hover': {
                    backgroundColor: theme.palette.action.hover,
                    color: theme.palette.text.primary,
                  },
                }}
              >
                <Icon icon="material-symbols-light:keyboard-return-rounded" width={ICON_WIDTH} height={ICON_HEIGHT} />
              </IconButton>
            </Tooltip>

            <Tooltip title="Data info" placement="right" arrow>
              <IconButton
                onClick={() => setActiveSection(activeSection === 'dataset-info' ? null : 'dataset-info')}
                sx={{
                  width: HEADER_HEIGHT,
                  height: 48,
                  borderRadius: 0,
                  backgroundColor: activeSection === 'dataset-info' ? theme.palette.primary.main : 'transparent',
                  color: activeSection === 'dataset-info' ? theme.palette.primary.contrastText : theme.palette.text.primary,
                  '&:hover': {
                    backgroundColor: activeSection === 'dataset-info' ? theme.palette.primary.dark : theme.palette.action.hover,
                  },
                }}
              >
                <Icon icon="material-symbols-light:info-outline" width={ICON_WIDTH} height={ICON_HEIGHT} />
              </IconButton>
            </Tooltip>

            <Box sx={{ width: HEADER_HEIGHT, borderBottom: `1px solid ${theme.palette.divider}` }}> </Box>

            <Tooltip title="Tissue image layer" placement="right" arrow>
              <IconButton
                onClick={() => setActiveSection(activeSection === 'tissue' ? null : 'tissue')}
                sx={{
                  width: HEADER_HEIGHT,
                  height: 48,
                  borderRadius: 0,
                  backgroundColor: activeSection === 'tissue' ? theme.palette.primary.main : 'transparent',
                  color: activeSection === 'tissue' ? theme.palette.primary.contrastText : theme.palette.text.primary,
                  '&:hover': {
                    backgroundColor: activeSection === 'tissue' ? theme.palette.primary.dark : theme.palette.action.hover,
                  },
                }}
              >
                <Icon icon="hugeicons:image-02" width={ICON_WIDTH} height={ICON_HEIGHT} />
              </IconButton>
            </Tooltip>

            <Tooltip title="Cells layer" placement="right" arrow>
              <IconButton
                onClick={() => setActiveSection(activeSection === 'cells' ? null : 'cells')}
                sx={{
                  width: HEADER_HEIGHT,
                  height: 48,
                  borderRadius: 0,
                  backgroundColor: activeSection === 'cells' ? theme.palette.primary.main : 'transparent',
                  color: activeSection === 'cells' ? theme.palette.primary.contrastText : theme.palette.text.primary,
                  '&:hover': {
                    backgroundColor: activeSection === 'cells' ? theme.palette.primary.dark : theme.palette.action.hover,
                  },
                }}
              >
                <Badge badgeContent={cellsDataState.cellAnnotationsSelection ? 1 : 0} color="primary">
                  <Icon icon="material-symbols-light:scatter-plot-outline" width={ICON_WIDTH} height={ICON_HEIGHT} />
                </Badge>
              </IconButton>
            </Tooltip>

            {transcriptsAvailable && (
              <Tooltip title="Transcripts layer" placement="right" arrow>
                <IconButton
                  onClick={() => setActiveSection(activeSection === 'transcripts' ? null : 'transcripts')}
                  sx={{
                    width: HEADER_HEIGHT,
                    height: 48,
                    borderRadius: 0,
                    backgroundColor: activeSection === 'transcripts' ? theme.palette.primary.main : 'transparent',
                    color: activeSection === 'transcripts' ? theme.palette.primary.contrastText : theme.palette.text.primary,
                    '&:hover': {
                      backgroundColor: activeSection === 'transcripts' ? theme.palette.primary.dark : theme.palette.action.hover,
                    },
                  }}
                >
                  <Badge badgeContent={transcriptSelection.length} color="primary">
                    <Icon icon="ph:dna-light" width={ICON_WIDTH} height={ICON_HEIGHT} />
                  </Badge>
                </IconButton>
              </Tooltip>
            )}

            <Box sx={{ flexGrow: 1 }} />

            <Tooltip title="Download current view as image with legends" placement="right" arrow>
              <IconButton
                onClick={() => handleImageDownload(
                  deckRef,
                  cellsDataState.cellAnnotationsSelection, cellsDataState.cellAnnotationsCats, cellAnnotationsColorMap,
                  transcriptsViewType, transcriptHeatmapCountRange, transcriptSelection, TRANSCRIPT_COLORS, layerVisibility, pairedTranscripts,
                  cellColorOverrides, celltypeHierarchy, tissueManifestEntry,
                  cellsDataState.annotationType, cellsDataState.continuousRange)}
                sx={{
                  width: HEADER_HEIGHT,
                  height: 48,
                  borderRadius: 0,
                }}
              >
                <Icon icon="hugeicons:image-download-02" width={ICON_WIDTH} height={ICON_HEIGHT} />
              </IconButton>
            </Tooltip>

            <Typography
              variant="caption"
              sx={{
                p: 1,
                opacity: 0.5,
                borderTop: `1px solid ${theme.palette.divider}`,
                textAlign: 'center',
                mb: 3
              }}
            >
              v{APP_VERSION}
            </Typography>
          </Box>


          {sidebarVisible && activeSection && (
            <Box sx={{
              position: 'absolute',
              top: 0,
              left: HEADER_HEIGHT,
              zIndex: 999,
              height: '100vh',
              maxHeight: 'calc(100vh - 32px)',
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'stretch',
            }}>

              {/* MAIN PANEL */}
              <Box sx={{
                backgroundColor: theme.palette.background.paper,
                borderRadius: 0,
                boxShadow: 3,
                width: '28vw',
                minWidth: '300px',
                maxWidth: '400px',
                height: '100%',
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
              }}>

              <Box
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  p: 2,
                }}
              >
                <Box sx={{ display: 'flex', alignItems: 'center' }}>
                  <Typography variant="h6">
                    {activeSection === 'dataset-info' && 'Data info'}
                    {activeSection === 'tissue' && 'Tissue Image Layer'}
                    {activeSection === 'cells' && 'Cells Layer'}
                    {activeSection === 'transcripts' && 'Transcripts Layer'}
                  </Typography>
                </Box>

                <Box sx={{ display: 'flex', alignItems: 'center' }}>
                  {(activeSection === 'cells' || activeSection === 'transcripts') && (
                    <Tooltip title="Settings" placement="bottom" arrow>
                      <IconButton
                        onClick={() => setSettingsOpen(prev => !prev)}
                        size="small"
                        sx={{
                          color: settingsOpen ? theme.palette.primary.main : theme.palette.text.primary,
                        }}
                      >
                        <Icon icon="material-symbols-light:settings-outline" width={ICON_WIDTH} height={ICON_HEIGHT} />
                      </IconButton>
                    </Tooltip>
                  )}

                  {activeSection && activeSection !== "dataset-info" && (
                    <Tooltip title={dataVisibility[activeSection] ? "Hide layer" : "Show layer"} placement="bottom" arrow>
                      <IconButton
                        onClick={() => handleDataVisibility(activeSection, !dataVisibility[activeSection])}
                        size="small"
                      >
                        <Icon
                          icon={dataVisibility[activeSection] ? "material-symbols-light:visibility-outline" : "material-symbols-light:visibility-off-outline"}
                          width={ICON_WIDTH}
                          height={ICON_HEIGHT}
                        />
                      </IconButton>
                    </Tooltip>
                  )}

                  <Tooltip title="Hide sidebar" placement="bottom" arrow>
                    <IconButton
                      onClick={() => setActiveSection(null)}
                      size="small"
                    >
                      <Icon icon="material-symbols-light:close" width={ICON_WIDTH} height={ICON_HEIGHT} />
                    </IconButton>
                  </Tooltip>
                </Box>
              </Box>

              <Box sx={{
                flex: 1,
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
                p: 1,
              }}>

                {activeSection === 'dataset-info' && (
                  <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
                    <Box sx={{ flexGrow: 1, overflowY: 'auto', px: 1 }}>
                      {DatasetInfoDisplay({ datasetInfo, datasetTranscriptsInfo, datasetGenePanelInfo, datasetConfig }) as React.ReactNode}
                    </Box>
                  </Box>
                )}

                {activeSection === 'tissue' && (
                  <Box sx={{ p: 2, overflowY: 'auto' }}>
                    <Box sx={{ mb: 1 }}>
                      <Box>

                        {omeTiffConfig?.channels?.map((channel: Channel) => {
                          const isVisible = channelVisibility[channel.channel_number] ?? true;
                          const contrastRange = channelContrast[channel.channel_number] ?? [
                            channel.contrast.defaultLower,
                            channel.contrast.defaultUpper
                          ];

                          return (
                            <Box key={channel.channel_number} sx={{ mb: 2 }}>

                              <Box sx={{ display: 'flex', alignItems: 'center', mb: 0 }}>

                                <ColorSwatchPicker
                                  color={channelColorOverrides[channel.channel_number] || channel.color}
                                  onColorChange={(newRgb) => {
                                    setChannelColorOverrides(prev => ({
                                      ...prev,
                                      [channel.channel_number]: newRgb
                                    }));
                                  }}
                                />

                                <Typography variant="body1" sx={{ opacity: 1 }}>
                                  {channel.channel_name}
                                </Typography>
                              </Box>

                              <Box sx={{ ml: 2, mb: 1 }}>
                                <FormControlLabel
                                  label="Channel visible"
                                  control={
                                    <Checkbox
                                      checked={isVisible}
                                      onChange={(e) =>
                                        setChannelVisibility(prev => ({
                                          ...prev,
                                          [channel.channel_number]: e.target.checked
                                        }))
                                      }
                                      size="small"
                                      sx={{ p: 0.5, mr: 0.5 }}
                                    />
                                  }
                                />

                                <Box sx={{ display: 'flex', alignItems: 'center', mb: 0.5 }}>
                                  <Typography variant="body2" sx={{ mr: 2, whiteSpace: 'nowrap' }}>
                                    Contrast limits:
                                  </Typography>
                                  <Slider
                                    value={contrastRange}
                                    onChange={(_event, value) => {
                                      setChannelContrast(prev => ({
                                        ...prev,
                                        [channel.channel_number]: value as [number, number]
                                      }))
                                    }}
                                    valueLabelDisplay="auto"
                                    min={1}
                                    max={channel.contrast.defaultUpper * 3}
                                    sx={{ flexGrow: 1 }}
                                  />
                                </Box>
                              </Box>

                            </Box>
                          );
                        })}

                      </Box>
                    </Box>
                  </Box>
                )}

                {activeSection === 'cells' && (
                  <Box sx={{ p: 1, flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column'}}>
                    <Box sx={{ mb: 2, flexShrink: 0 }}>
                      <Autocomplete<CellAnnotationOptionType, false, false, false>
                        options={cellAnnotationDropdownOptions}
                        loading={isLoadingAnnotations}
                        value={cellsDataState.cellAnnotationsSelection}
                        onChange={(
                          _event: React.SyntheticEvent,
                          newValue: CellAnnotationOptionType | null
                        ) => {
                          if (!newValue) {
                            setCellsDataState(prev => ({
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
                      {isLoadingPolygonAnnotations && (<Box sx={{ mt: 1, mb: 1 }}><CustomLoadingCircle size={24} text={'Loading cells...'}></CustomLoadingCircle></Box>)}
                    </Box>

                    {!cellsDataState.cellAnnotationsSelection && !isLoadingPolygonAnnotations && (
                      <Box sx={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        py: 4,
                        opacity: 0.6
                      }}>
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
                          />
                        )}
                        <ContinuousColorBar range={cellsDataState.continuousRange} />
                      </Box>
                    )}

                    {cellsDataState.annotationType !== 'continuous' && cellsDataState.cellAnnotationsCats.length > 0 && (
                      <Box sx={{ mb: 2, flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                        <Button
                          variant="outlined" size="small"
                          sx={{ cursor: 'pointer', mb: 2, flexShrink: 0, alignSelf: 'flex-start' }}
                          onClick={handleToggleAllCellLayers}
                        >
                          {Object.values(layerVisibility).every(v => v) ? 'Hide All' : 'Show All'}
                        </Button>

                        {/* total cell count*/}
                        <Box sx={{ display: 'flex', alignItems: 'center', mt: 1, mb:1, flexShrink: 0 }}>
                          <Typography variant="body2" sx={{ fontWeight: 'bold' }}>
                            Total cell polygons:{' '}
                            {sumCellCountsOfVisibleGroups(cellsDataState.cellAnnotationsCodes, layerVisibility).toLocaleString()}
                          </Typography>
                        </Box>

                        <Box sx={{
                          flex: 1,
                          minHeight: 0,
                          overflowY: 'auto',
                          paddingRight: '8px',
                        }}>
                          {(() => {

                            const hierarchyLevels: any = celltypeHierarchy.celltype_hierarchy_levels || [];
                            const hierarchyKeys = celltypeHierarchy.keys || {};
                            const l1Keys = Object.keys(hierarchyKeys);

                            const selectionValue = cellsDataState.cellAnnotationsSelection?.value;
                            const isHierarchyLevelSelected = selectionValue ? hierarchyLevels.includes(selectionValue) : false;
                            const isPlottingLevel1 = cellsDataState.cellAnnotationsCats.every((cat: string) => l1Keys.includes(cat));
                            const shouldGroup = isHierarchyLevelSelected && !isPlottingLevel1;

                            // total across all cell types, for per-row proportion bars
                            const totalCells = cellsDataState.cellAnnotationsCats.reduce(
                              (sum: number, _cat: string, i: number) => sum + (cellsDataState.cellAnnotationsCodes[i]?.length || 0),
                              0
                            );

                            const renderLegendItem = (celltype: string, idx: number) => {
                              const color = cellColorOverrides[celltype] || cellAnnotationsColorMap[celltype] || [128, 128, 128];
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
                                    height: 30,
                                    mb: 0.5,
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
                                      setCellColorOverrides(prev => ({
                                        ...prev,
                                        [celltype]: newRgb
                                      }));
                                    }}
                                  />

                                  {/* proportion bar — fills the remaining width to the right */}
                                  <Box sx={{
                                    position: 'relative',
                                    flexGrow: 1,
                                    height: '100%',
                                    ml: 0.5,
                                    borderRadius: 1,
                                    overflow: 'hidden',
                                    display: 'flex',
                                    alignItems: 'center',
                                  }}>
                                    {/* full-width transparent grey track */}
                                    <Box sx={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(128,128,128,0.15)' }} />
                                    {/* proportion bar growing from the left */}
                                    <Box sx={{
                                      position: 'absolute',
                                      left: 0, top: 0, bottom: 0,
                                      width: `${pct}%`,
                                      border: `2px solid rgba(${r}, ${g}, ${b}, ${isVisible ? 0.6 : 0.2})`,
                                      backgroundColor: `rgba(${r}, ${g}, ${b}, ${isVisible ? 0.6 : 0.2})`,
                                    }} />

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
                                      }}
                                    >
                                      <Box component="span" sx={{ fontWeight: 'bold' }}>{celltype}</Box>{' '}
                                      <Box component="span" sx={{ fontSize: '0.9em' }}>
                                        ({count.toLocaleString()}) ({pct.toFixed(1)}%)
                                      </Box>
                                    </Typography>
                                  </Box>
                                </Box>
                              );
                            };

                            const countForIdx = (i: number) => cellsDataState.cellAnnotationsCodes[i]?.length || 0;

                            if (!shouldGroup) {
                              return cellsDataState.cellAnnotationsCats
                                .map((celltype: string, idx: number) => ({ celltype, idx }))
                                .sort((a, b) => countForIdx(b.idx) - countForIdx(a.idx))
                                .map(({ celltype, idx }) => renderLegendItem(celltype, idx));
                            }

                            const groupedItems: Record<string, { celltype: string; idx: number }[]> = {};

                            type HierarchyLevel = {
                              label_L2?: string[];
                              label_L3?: string[];
                            };

                            const getParentL1 = (catName: string) => {
                              for (const [l1, levels] of Object.entries(hierarchyKeys as Record<string, HierarchyLevel>)) {
                                if (levels.label_L2?.includes(catName) || levels.label_L3?.includes(catName)) {
                                  return l1;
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
                                    onClick={() => setCollapsedCellGroups(prev => ({ ...prev, [parentKey]: !prev[parentKey] }))}
                                    sx={{ display: 'flex', alignItems: 'center', cursor: 'pointer', mt: 1 }}
                                  >
                                    <IconButton size="small" sx={{ p: 0, mr: 0.5 }}>
                                      <Icon
                                        icon={collapsedCellGroups[parentKey] ? 'material-symbols-light:chevron-right' : 'material-symbols-light:keyboard-arrow-down'}
                                        width={20}
                                        height={20}
                                      />
                                    </IconButton>
                                    <Typography variant="subtitle2" sx={{ fontWeight: 'bold' }}>
                                      {parentKey}
                                    </Typography>
                                  </Box>
                                  <Box sx={{ borderBottom: 1, borderColor: 'divider', mb: 1 }} />

                                  {!collapsedCellGroups[parentKey] && groupedItems[parentKey]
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
                )}

                {activeSection === 'transcripts' && (
                  <Box sx={{ overflowY: 'auto' }}>
                    {renderTranscriptControls()}
                  </Box>
                )}
              </Box>
              </Box>
              {/* END MAIN PANEL */}

              {/* SETTINGS PANEL — stacks horizontally beside the main panel */}
              {settingsOpen && (activeSection === 'cells' || activeSection === 'transcripts') && (
                <Box sx={{
                  backgroundColor: theme.palette.background.paper,
                  borderLeft: `1px solid ${theme.palette.divider}`,
                  boxShadow: 3,
                  width: '24vw',
                  minWidth: '280px',
                  maxWidth: '360px',
                  height: '100%',
                  overflow: 'hidden',
                  display: 'flex',
                  flexDirection: 'column',
                }}>
                  <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', p: 2 }}>
                    <Typography variant="h6">Settings</Typography>
                    <Tooltip title="Close settings" placement="bottom" arrow>
                      <IconButton onClick={() => setSettingsOpen(false)} size="small">
                        <Icon icon="material-symbols-light:close" width={ICON_WIDTH} height={ICON_HEIGHT} />
                      </IconButton>
                    </Tooltip>
                  </Box>

                  <Box sx={{ flex: 1, overflowY: 'auto', p: 1 }}>
                    {activeSection === 'cells' && (
                      <Box sx={{ p: 1 }}>
                        <Box sx={{ display: 'flex', alignItems: 'center', mt: 2}}>
                          <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>
                            Opacity
                          </Typography>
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

                        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mt: 2 }}>
                          <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>
                            Resolution
                          </Typography>
                          <ToggleButtonGroup
                            color="primary"
                            value={polygonResolutionLevel as PolygonResolutionLevelType}
                            exclusive
                            onChange={handlePolygonResolutionChange}
                            size="small"
                          >
                            <ToggleButton value="low">Low</ToggleButton>
                            <ToggleButton value="medium">Medium</ToggleButton>
                            <ToggleButton value="high">High</ToggleButton>
                          </ToggleButtonGroup>
                        </Box>

                        {polygonResolutionLevel === 'high' && nCells > 1_000_000 && (
                          <Alert severity="warning" sx={{ mt: 2 }}>
                            High resolution with over 1 million cells will incur significant performance costs.
                          </Alert>
                        )}
                      </Box>
                    )}

                    {activeSection === 'transcripts' && renderTranscriptSettings()}
                  </Box>
                </Box>
              )}
            </Box>
          )}
          <div style={{ width: '100vw', height: '100vh', overflow: 'hidden' }}>
            <DeckGL
              ref={deckRef as any}
              layers={[
                new MultiscaleImageLayer({
                  id: 'multiscale-image-layer',
                  loader: loader.data,
                  contrastLimits: imageChannelProps.contrastLimits,
                  colors: imageChannelProps.colors,
                  channelsVisible: imageChannelProps.channelsVisible,
                  selections: imageChannelProps.selections,
                  opacity: tissueLayerVisible ? 1 : 0,
                  extensions: extensions,
                } as any),

                new MultiscaleImageLayer({
                  id: 'overview-image-layer',
                  loader: loader.data,
                  contrastLimits: imageChannelProps.contrastLimits,
                  colors: imageChannelProps.colors,
                  channelsVisible: imageChannelProps.channelsVisible,
                  selections: imageChannelProps.selections,
                  extensions: extensions,
                  visible: true,
                } as any),

                boundingBoxLayer,

                ...layers
              ]}
              layerFilter={({ layer, viewport }: { layer: any, viewport: any }) => {
                if (viewport.id === 'detail') {
                  return layer.id !== 'overview-image-layer'
                    && layer.id !== 'minimap-bounding-box';
                }
                if (viewport.id === 'overview') {
                  return layer.id === 'overview-image-layer'
                    || layer.id === 'minimap-bounding-box';
                }
                return true;
              }}
              views={[
                new DetailView({
                  id: 'detail',
                  height: '100%',
                  width: '100%',
                  controller: true
                } as any).getDeckGlView(),

                new OverviewView({
                  id: 'overview',
                  loader: loader.data,
                  detailHeight: window.innerHeight,
                  detailWidth: window.innerWidth,
                  margin: 10,
                  scale: 2,
                  position: 'top-right',
                  // Bound both dimensions to the same range so the minimap's
                  // longer side is always 200px regardless of image aspect
                  // ratio. Without matching height bounds, portrait images
                  // fall back to viv's 350px maximumHeight default and the
                  // minimap renders oversized.
                  minimumWidth: 100,
                  maximumWidth: 200,
                  minimumHeight: 100,
                  maximumHeight: 200,
                  controller: false
                } as any).getDeckGlView()
              ]}
              viewState={viewState}
              onViewStateChange={({ viewId, viewState: newViewState }) => {
                if (viewId === 'detail') {
                  setViewState((prev: any) => ({
                    ...prev,
                    detail: newViewState
                  }));

                  const legend = document.getElementById('size-legend-text');
                  if (legend) {
                    const currentZoom = newViewState.zoom ?? 0;
                    const physicalSizeX = omeTiffConfig?.physical_size_x || 1.0;
                    const convertedDistance = physicalSizeX * 300 / Math.pow(2, currentZoom);
                    legend.textContent = formatScaleBarDistance(convertedDistance);
                  }
                }
              }}
              //@ts-ignore
              glOptions={{ preserveDrawingBuffer: true }}
              useDevicePixels={false}
            />
          </div>
          {minimapBox && (
            <div
              style={{
                position: 'absolute',
                top: 10,
                right: 10,
                width: minimapBox.width,
                height: minimapBox.height,
                border: '1px solid white',
                boxSizing: 'border-box',
                pointerEvents: 'none',
                zIndex: 1,
              }}
            />
          )}
          {tooltipContent && (
            <div
              style={{
                position: "absolute",
                left: tooltipPos.x + 10,
                top: tooltipPos.y,
                pointerEvents: "auto",
                background: "rgba(0,0,0,0.8)",
                color: "white",
                padding: "8px 12px",
                borderRadius: "4px",
                fontSize: "12px",
                fontFamily: "monospace",
                zIndex: 1000,
                minWidth: "200px",
              }}
            >
              <IconButton
                size="small"
                style={{
                  position: "absolute",
                  top: "4px",
                  right: "4px",
                  color: "white",
                }}
                onClick={() => {
                  setTooltipContent(null);
                  setSelectedPolygonIndex(null);
                }}
              >
                <CloseIcon fontSize="small" />
              </IconButton>
              <div style={{ paddingTop: "20px" }}>{tooltipContent}</div>
            </div>
          )}

          <SizeLegend viewState={viewState} omeTiffConfig={omeTiffConfig} />
        </Box>
      )}

    </ThemeProvider>
  );
}

export default App;

export const renderToDOM = (container: HTMLDivElement) => {
  const root = createRoot(container);
  root.render(<App />);
  return root;
};