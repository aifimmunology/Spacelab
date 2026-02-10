import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createRoot } from 'react-dom/client';

// ui imports
import {
  Box, Typography, Slider, CircularProgress, Alert, Autocomplete, TextField,
  Checkbox, Button, IconButton, Tooltip, Badge, FormControlLabel, ToggleButtonGroup, ToggleButton,
  Divider
} from '@mui/material';
import CloseIcon from "@mui/icons-material/Close";
import { Icon } from '@iconify/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import CssBaseline from '@mui/material/CssBaseline';

// data layer imports
import { SolidPolygonLayer, PathLayer } from '@deck.gl/layers';
import type { Deck } from "@deck.gl/core";
import PictureInPictureViewer from './customViv'
import { getChannelStats, loadOmeTiff } from '@hms-dbmi/viv';
import { openArray, openGroup } from 'zarr';

// local imports
import type {
  AppProps, CellAnnotationsColorMapType, CellsDataStateType, PolygonResolutionLevelType,
  binaryPolygonDataType, ActiveSelectionType, OmeTiffDataType, ChannelStateType, CellAnnotationOptionType,
  PolygonPickingInfo
} from '../config/types';
import { useDatssetInfo, usePolygonData, generateTranscriptDensityGrid } from './dataLoaders';
import { useTranscriptsLayer } from './transcriptsLayer';
import {
  APP_VERSION, ROOT_URL, HEADER_HEIGHT, ICON_HEIGHT, ICON_WIDTH,
  TRANSCRIPT_COLORS, ANNOTATION_COLORS, contrastSliderMin, contrastSliderMax, polygonResolutionOptions,
  cellAnnotationOptions, omeTiffScaleFactor
} from '../config/constants';
import { separateGroups, sumCellCountsOfVisibleGroups, getPolygonInfoFromZarr } from '../utils/functions';
import HeaderBar from '../ui/header';
import CustomLoadingCircle from '../ui/loading'
import DatasetInfoDisplay from './info'
import ViewCellPolygonsAsToggle from '../ui/cellsLayerMenu'
import { getPolygonTooltip } from '../utils/functions'
import { handleImageDownload } from './imageSaver'


// OME-TIF URLs
const url = 'http://localhost:8000/morphology_focus_bioformats.ome.tif'; // OME-TIFF
// const url = 'http://localhost:8000/128_morphology_focus_bioformats.ome.tif'; // OME-TIFF
// const url = 'https://viv-demo.storage.googleapis.com/Vanderbilt-Spraggins-Kidney-MxIF.ome.tif'
// const url = 'http://localhost:8000/output_pyramid.ome.tif ';

// initialize polygon worker
const polygonWorker = new Worker(new URL('../workers/polygons.worker.ts', import.meta.url), {
  type: 'module'
});


// main app component
const App: React.FC<AppProps> = ({ }) => {

  // track rerenders for development
  const renderCountRef = useRef(0);
  useEffect(() => {
    renderCountRef.current += 1;
    console.log(`>>>>> RENDER #${renderCountRef.current}`);
  });


  // deck reference which is needed to obtain canvas to download image
  const deckRef = useRef<{ deck: typeof Deck }>(null);


  // ui theme based on system preference and/or darkmode toggle
  const getSystemTheme = () =>
    window.matchMedia &&
      window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';

  const [mode, setMode] = useState<'light' | 'dark'>(getSystemTheme());

  // update if system changes while app is running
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

  // generate theme with memo
  const theme = useMemo(() => createTheme({ palette: { mode } }), [mode]);
  const deckBgColor = mode === 'dark' ? '#000000' : '#f0f0f0';
  const iconColor = mode === 'light' ? '#000000' : '#f0f0f0';


  // states: ui
  const [sidebarVisible, setSidebarVisible] = useState(true);
  const [activeSection, setActiveSection] = useState<ActiveSelectionType>(null); // 'tissue', 'cells', 'transcripts', or null
  const { datasetInfo, datasetTranscriptsInfo, datasetGenePanelInfo, datasetConfig } = useDatssetInfo();
  const [tooltipContent, setTooltipContent] = useState<React.ReactNode>(null);
  const [tooltipPos, setTooltipPos] = useState({ x: 0, y: 0 });

  // initial state
  const initialDataVisibility = {
    tissue: true,
    cells: true,
    transcripts: true,
  };

  const [dataVisibility, setDataVisibility] = useState<Record<string, boolean>>(initialDataVisibility);
  const [tissueLayerVisible, setTissueLayerVisible] = useState(true);
  const [cellsLayerVisible, setCellsLayerVisible] = useState(true);

  const handleDataVisibility = useCallback((key: string, checked: boolean) => {
    if (key === 'tissue') {
      setTissueLayerVisible(checked);
    } else if (key === 'cells') {
      setCellsLayerVisible(checked);
    }
    // Transcripts visibility is handled by passing dataVisibility.transcripts to the hook below
    setDataVisibility(prev => ({ ...prev, [key]: checked }));
  }, []);


  // load ome tiff
  const [loader, setLoader] = useState<OmeTiffDataType | null>(null); // ome-tif loader
  const [autoProps, setAutoProps] = useState<ChannelStateType>(null); // auto-computed image channel props

  useEffect(() => {
    let mounted = true;
    loadOmeTiff(url)
      .then((loader: OmeTiffDataType) => {
        if (!mounted) return;
        setLoader(loader);
      })
      .catch((err: any) => console.error('OME-TIFF load error:', err)); // use any since error could theoretically be anything

    return () => { mounted = false; };
  }, []);


  // compute the props for the ome tiff (color, contrast, selections, etc.)
  async function computeProps(loader: OmeTiffDataType) {
    if (!loader) return null;
    // use lowest level of image pyramid to calculate stats.
    const source = loader.data[loader.data.length - 1];
    const stats = await Promise.all(imageChannelProps.selections.map(async selection => {
      const raster = await source.getRaster({ selection });
      return getChannelStats(raster.data);
    }));
    return imageChannelProps as ChannelStateType;
  }

  // compute the props for the ome tiff (color, contrast, selections, etc.)
  useEffect(() => {
    computeProps(loader).then(setAutoProps)
  }, [loader])


  // states: image
  const [dapiChannelVisible, setDapiChannelVisible] = useState<boolean>(true);
  const [boundaryChannelVisible, setBoundaryChannelVisible] = useState<boolean>(true);
  const [interiorRnaChannelVisible, setInteriorRnaChannelVisible] = useState<boolean>(true);
  const [interiorProteinChannelVisible, setInteriorProteinChannelVisible] = useState<boolean>(true);

  const [dapiChannelContrastRange, setDapiChannelContrastRange] = useState<[number, number]>([1000, 3100]);
  const [boundaryChannelContrastRange, setBoundaryChannelContrastRange] = useState<[number, number]>([100, 7000]);
  const [interiorRnaChannelContrastRange, setInteriorRnaChannelContrastRange] = useState<[number, number]>([1000, 4800]);
  const [interiorProteinChannelContrastRange, setInteriorProteinChannelContrastRange] = useState<[number, number]>([100, 6000]);

  // Hardcoded rendering properties for now
  const imageChannelProps = useMemo(() => ({
    selections: [
      { z: 0, t: 0, c: 0 },
      { z: 0, t: 0, c: 1 },
      { z: 0, t: 0, c: 2 },
      { z: 0, t: 0, c: 3 },
    ],
    colors: [
      [0, 26, 255],
      [7, 245, 59],
      [252, 3, 198],
      [255, 255, 0],
    ],
    contrastLimits: [
      dapiChannelContrastRange,
      boundaryChannelContrastRange,
      interiorRnaChannelContrastRange,
      interiorProteinChannelContrastRange,
    ],
    channelsVisible: [dapiChannelVisible, boundaryChannelVisible, interiorRnaChannelVisible, interiorProteinChannelVisible],
  }), [dapiChannelContrastRange, boundaryChannelContrastRange, interiorRnaChannelContrastRange,
    interiorProteinChannelContrastRange, dapiChannelVisible, boundaryChannelVisible,
    interiorRnaChannelVisible, interiorProteinChannelVisible]);


  // states: polygons
  const [isLoadingPolygonAnnotations, setIsLoadingPolygonAnnotations] = useState(false);
  const [cellAnnotations, setCellAnnotations] = useState<string>(); // Selected annotation key
  const [cellAnnotationsCodes, setCellAnnotationsCodes] = useState<Uint8Array>(new Uint8Array); // Actual annotation data
  const [cellAnnotationsCats, setCellAnnotationsCats] = useState<string[]>([]); // Actual annotation data
  const [cellAnnotationsColorMap, setCellAnnotationsColorMap] = useState<CellAnnotationsColorMapType>({})

  // combine cellAnnotations, cellAnnotationsCodes, cellAnnotationsCats to avoid state cascading effects
  const [cellsDataState, setCellsDataState] = useState<CellsDataStateType>({
    cellAnnotationsSelection: null,
    cellAnnotationsCodes: {},
    cellAnnotationsCats: [],
  });

  const [polygonOpacity, setPolygonOpacity] = useState(0.5);
  const [layerVisibility, setLayerVisibility] = useState<Record<number, boolean>>({});
  const [selectedPolygonIndex, setSelectedPolygonIndex] = useState<number | null>(null);
  const [cellsMenuAlignment, setCellsMenuAlignment] = useState<string>('solid');
  const [polygonResolutionLevel, setPolygonResolutionLevel] = useState<PolygonResolutionLevelType>("medium");

  const { obsKeysForPlottingAnnotations, polygonOffset, polygonCoords, loading: polygonLoading, error: polygonError } = usePolygonData(ROOT_URL);

  const handleOpacityChange = useCallback((event: Event, value: number | number[]) => {
    setPolygonOpacity(value as number);
  }, []);

  const handlePolygonResolutionChange = useCallback(
    (_event: React.MouseEvent<HTMLElement>, value: string | null) => {
      if (value !== null) {
        setPolygonResolutionLevel(value as PolygonResolutionLevelType);
      }
    },
    []
  );

  const handleCellLayerVisibilityChange = useCallback((layerIndex: number, visible: boolean) => {
    setLayerVisibility(prev => ({
      ...prev,
      [layerIndex]: visible
    }));
  }, []);

  const handleToggleAllCellLayers = useCallback(() => {
    const allVisible = Object.values(layerVisibility).every(visible => visible);
    const newVisibility: Record<number, boolean> = {};
    cellsDataState.cellAnnotationsCats.forEach((_, idx) => {
      newVisibility[idx] = !allVisible;
    });
    setLayerVisibility(newVisibility);
  }, [layerVisibility, cellAnnotationsCats]);

  const handleCellsMenuTypeChange = (
    event: React.MouseEvent<HTMLElement>,
    newAlignment: string,
  ) => {
    if (newAlignment !== null) {
      setCellsMenuAlignment(newAlignment);
    }
  };

  const handleCellAnnotationsChange = async (event: React.SyntheticEvent, selectedKey: string) => {
    try {
      let cats: string[] = [];
      let codeData: Uint8Array = new Uint8Array();

      if (selectedKey !== 'None') {
        const obsAttrs = await openGroup(`${ROOT_URL}/cell_info.zarr/obs/${selectedKey}/`);
        const attrs = await obsAttrs.attrs.asObject();
        cats = attrs['categories'];

        const codeArr = await openArray({ store: `${ROOT_URL}/cell_info.zarr/obs/${selectedKey}/codes/` });
        const codes = await codeArr.get(null) as unknown as { data: Uint8Array };
        codeData = codes.data;

      } else {
        const obsAttrs = await openGroup(`${ROOT_URL}/cells.zarr/`);
        const attrs = await obsAttrs.attrs.asObject();
        cats = ['All cells'];
        codeData = new Uint8Array(attrs['number_cells']);
      }

      const separatedCellAnnotationsCodes = separateGroups(codeData);

      setCellsDataState({
        cellAnnotationsSelection: { label: selectedKey, value: selectedKey },
        cellAnnotationsCodes: separatedCellAnnotationsCodes,
        cellAnnotationsCats: cats,
      });

      // color map
      const cellColorMap = {} as Record<string, [number, number, number]>
      const cellKeys = Object.keys(separatedCellAnnotationsCodes) as string[]
      let i = 0;
      for (const key of cellKeys) {
        cellColorMap[key] = ANNOTATION_COLORS[i];
        i++;
      }
      setCellAnnotationsColorMap(cellColorMap)

    } catch (error) {
      console.error('Failed to fetch cell annotation data:', error);
    }
  };

  // hide polygon click for now
  // const handlePolygonClick = async (info: any, ROOT_URL: string) => {
  //   if (!info.object) {
  //     setTooltipContent(null);
  //     setSelectedPolygonIndex(null);
  //     return;
  //   }

  //   setTooltipContent(<CustomLoadingCircle  size={14} text="Loading cell info " />);
  //   setTooltipPos({ x: info.x, y: info.y });
  //   setSelectedPolygonIndex(info.object);

  //   const polyInfo = await getPolygonInfoFromZarr(info.index, ROOT_URL);

  //   setTooltipContent(
  //     <div>
  //       <div dangerouslySetInnerHTML={{ __html: polyInfo }} />
  //       <div style={{ marginTop: "6px", opacity: 0.7 }}>
  //         Layer: {info.layer.id}
  //       </div>
  //     </div>
  //   );
  // };

  // to hold the binary data received from worker
  const [binaryPolygonData, setBinaryPolygonData] = useState<binaryPolygonDataType | null>(null);
  const polygonWorkerRef = useRef<Worker | null>(null);

  // handle cells layer visibility state when cellAnnotationsCats changes
  useEffect(() => {
    if (cellsDataState.cellAnnotationsCats.length > 0) {
      setLayerVisibility(prev => {
        const next = { ...prev };
        let hasChanges = false;

        cellsDataState.cellAnnotationsCats.forEach((_, index) => {
          // If this layer index doesn't exist in visibility state yet, default it to TRUE
          if (next[index] === undefined) {
            next[index] = true;
            hasChanges = true;
          }
        });

        return hasChanges ? next : prev;
      });
    }
  }, [cellsDataState.cellAnnotationsCats]);


  // polygons worker lifecycle management
  useEffect(() => {
    polygonWorkerRef.current = polygonWorker;

    // listener
    polygonWorker.onmessage = (event) => {
      const { type, payload } = event.data;
      if (type === 'SUCCESS') {
        setBinaryPolygonData(payload);
      } else if (type === 'ERROR') {
        console.error('Polygon Worker Error:', payload);
      }
    };

    polygonWorker.onerror = (err) => {
      console.error('Polygon Worker encountered an error:', err);
    };

    // cleanup 
    return () => {
      polygonWorker.terminate();
      polygonWorkerRef.current = null;
    };
  }, []); // run once


  // send data
  useEffect(() => {
    if (!polygonCoords || !cellsDataState?.cellAnnotationsCodes || !polygonWorkerRef.current) return;

    const resolution = polygonResolutionOptions[polygonResolutionLevel];

    // Send message to the ALREADY EXISTING worker
    polygonWorkerRef.current.postMessage({
      polygonCoords, // this is cloned
      polygonOffset,
      resolutionLevel: resolution,
      separatedCellAnnotationsCodes: cellsDataState.cellAnnotationsCodes
    });

  }, [
    polygonCoords,
    polygonOffset,
    polygonResolutionLevel,
    cellsDataState?.cellAnnotationsCodes
  ]);


  // make polygon layer
  const polygonLayers = useMemo(() => {
    if (!binaryPolygonData || !cellsDataState || !cellsDataState.cellAnnotationsSelection) return [];

    const { cellAnnotationsCats } = cellsDataState;
    const layers = [];

    // polygon coords are split by type (cells, clusters, etc). Make one layer per type
    for (const key in binaryPolygonData) {
      const keyInt = parseInt(key);

      // check ui visibility
      if (layerVisibility[keyInt] === false) continue;

      const annotationValue = cellAnnotationsCats[keyInt]
      const fillColor = cellAnnotationsColorMap[keyInt];

      // Get binary buffers for this specific group
      const dataKey = key as keyof typeof binaryPolygonData
      const { positions, startIndices, length } = binaryPolygonData[dataKey];

      if (cellsMenuAlignment === 'solid') {
        layers.push(new SolidPolygonLayer({
          id: annotationValue,
          data: {
            length: length, // number of paths (cells) in this layer
            startIndices: startIndices, // [0, 20, 40, ...] 
            attributes: {
              getPolygon: { value: positions, size: 2 }, // The flat XY buffer
            }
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
          onHover: (info: PolygonPickingInfo) => getPolygonTooltip(info),
          // onClick: (info) => handlePolygonClick(info, ROOT_URL),
          updateTriggers: {
            getColor: [fillColor]
          },
        }));

      } else {
        layers.push(new PathLayer({
          id: `${annotationValue}-outline`,
          data: {
            length: length, // number of paths (cells) in this layer
            startIndices: startIndices, // [0, 20, 40, ...] 
            attributes: {
              getPath: { value: positions, size: 2 }, // The flat XY buffer
            }
          },
          _pathType: 'open', // avoid double-closing since closed in worker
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
          onHover: (info: PolygonPickingInfo) => getPolygonTooltip(info),
          updateTriggers: {
            getColor: [fillColor]
          }
        }));
      }
    }

    return layers;
  }, [binaryPolygonData, layerVisibility, polygonOpacity, cellsMenuAlignment, cellsLayerVisible]);



  //////////////////////////////////////////////////////////////////////////////////////////////

  // ------------------------------------------------------------------
  // 1. Helper: Generate Binary Data Blob for Deck.gl
  // ------------------------------------------------------------------
  function generateGridLayerData(
    nCols: number,
    nRows: number,
    originX: number,
    originY: number,
    gridSizeX: number,
    gridSizeY: number,
    omeTiffScaleFactor: number
  ) {
    const numPolygons = nCols * nRows;

    // 5 vertices per square (BL -> BR -> TR -> TL -> BL)
    // 2 coordinates per vertex (x, y)
    const positionData = new Float32Array(numPolygons * 5 * 2);

    // Start indices: N+1 to mark start of each polygon + end of last one
    const startIndices = new Uint32Array(numPolygons + 1);

    let posIdx = 0;
    let polyIdx = 0;

    console.log("originX", originX);
    console.log("originY", originY);
    console.log("gridSizeX", gridSizeX);
    console.log("gridSizeY", gridSizeY);
    console.log("omeTiffScaleFactor", omeTiffScaleFactor);

    for (let row = 0; row < nRows; row++) {
      const yBottom = originY + row * gridSizeY;
      const yTop = yBottom + gridSizeY;

      for (let col = 0; col < nCols; col++) {
        const xLeft = originX + col * gridSizeX;
        const xRight = xLeft + gridSizeX;

        // Mark start of this polygon (index in vertex count, not float count)
        startIndices[polyIdx] = posIdx / 2;
        // Vertex 1: Bottom-Left
        positionData[posIdx++] = xLeft * omeTiffScaleFactor;
        positionData[posIdx++] = yBottom * omeTiffScaleFactor;

        // Vertex 2: Bottom-Right
        positionData[posIdx++] = xRight * omeTiffScaleFactor;
        positionData[posIdx++] = yBottom * omeTiffScaleFactor;

        // Vertex 3: Top-Right
        positionData[posIdx++] = xRight * omeTiffScaleFactor;
        positionData[posIdx++] = yTop * omeTiffScaleFactor;

        // Vertex 4: Top-Left
        positionData[posIdx++] = xLeft * omeTiffScaleFactor;
        positionData[posIdx++] = yTop * omeTiffScaleFactor;

        // Vertex 5: Bottom-Left (Repeat start to close the loop)
        positionData[posIdx++] = xLeft * omeTiffScaleFactor;
        positionData[posIdx++] = yBottom * omeTiffScaleFactor;

        polyIdx++;
      }
    }

    // Final index to close the buffer
    startIndices[polyIdx] = posIdx / 2;

    console.log("positions", positionData);
    console.log("startIndices", startIndices);
    console.log("length", numPolygons);

    return {
      length: numPolygons,
      startIndices: startIndices,
      attributes: {
        getPolygon: { value: positionData, size: 2 },
      },
    };
  }

  // ------------------------------------------------------------------
  // 2. Main Component Logic
  // ------------------------------------------------------------------
  const useGridLayer = (rootUrl: string, gridSize: number) => {
    const [gridDims, setGridDims] = useState<any | null>(null);

    // A. Fetch the dimensions
    useEffect(() => {
      let mounted = true;

      const loadData = async () => {
        try {
          // Assuming generateTranscriptDensityGrid is imported from your service
          const dims = await generateTranscriptDensityGrid(rootUrl, gridSize);

          if (mounted) {
            console.log("Fetched Grid Dims:", dims);
            setGridDims(dims);
          }
        } catch (err) {
          console.error("Error fetching grid dims:", err);
        }
      };

      if (rootUrl) loadData();

      return () => { mounted = false; };
    }, [rootUrl, gridSize]);


    // B. Generate the Layer
    const gridPolygonLayer = useMemo(() => {
      if (!gridDims) return null;

      // Destructure using the snake_case keys returned by your Python/Zarr service
      const {
        nCols,
        nRows,
        originX,
        originY,
        gridSizeX,
        gridSizeY
      } = gridDims;

      // Generate the binary data blob
      const binaryData = generateGridLayerData(
        nCols,
        nRows,
        originX,
        originY,
        gridSizeX,
        gridSizeY,
        omeTiffScaleFactor
      );
      console.log("Binary Data:", binaryData);

      return new SolidPolygonLayer({
        id: 'grid-layer',
        data: binaryData,

        // Critical for binary data performance
        _normalize: false,
        positionFormat: 'XY',

        // Visuals
        filled: true,
        stroked: true,
        getFillColor: [0, 0, 0, 50],     // Transparent fill
        getLineColor: [0, 255, 0, 150], // Green grid lines
        lineWidthMinPixels: 1,


        // Interaction
        pickable: true,
        autoHighlight: true,
        highlightColor: [255, 255, 0, 100],
      });
    }, [gridDims]);

    return gridPolygonLayer;
  };

  //////////////////////////////////////////////////////////////////////////////////////////////




  // --- TRANSCRIPTS HOOK ---
  const {
    layers: transcriptLayers,
    renderControls: renderTranscriptControls,
    isAvailable: transcriptsAvailable,
    selection: transcriptSelection, // for Badge & Download
    colorMap: transcriptColorMap, // for Download
    viewType: transcriptsViewType, // for Download
    countRange: transcriptHeatmapCountRange, // for Download
    isLoading: transcriptsLoading
  } = useTranscriptsLayer(dataVisibility.transcripts);


  // memoized array of all layers
  const layers = useMemo(() => {
    const layerArray = [];

    if (polygonLayers) {
      if (Array.isArray(polygonLayers)) {
        layerArray.push(...polygonLayers);
      } else {
        layerArray.push(polygonLayers);
      }
    }

    // Add transcript layers from the hook
    if (transcriptLayers) {
      if (Array.isArray(transcriptLayers)) {
        layerArray.push(...transcriptLayers);
      } else {
        layerArray.push(transcriptLayers);
      }
    }

    return layerArray;
  }, [polygonLayers, transcriptLayers]);

  //////////////////////////////////////////////////////////////////////////////////////////////
  // layers.push(useGridLayer(ROOT_URL, 10));
  //////////////////////////////////////////////////////////////////////////////////////////////




  // hide DZI code for now
  // const { dimensions, loading: metadataLoading, error: metadataError } = useDZIMetadata();
  // // some error handling
  // if (metadataError || polygonError) {
  //   return (
  //     <Box sx={{ p: 2 }}>
  //       <Alert severity="error">
  //         {metadataError || polygonError }
  //       </Alert>
  //     </Box>
  //   );
  // }

  // loading state
  if (polygonLoading) {
    return (
      <Box sx={{
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        height: '100vh'
      }}>
        <CircularProgress />
      </Box>
    );
  }

  if (!loader || !autoProps) return null;



  // app layout
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <HeaderBar theme={theme} mode={mode} setMode={setMode} datasetConfig={datasetConfig} />
      <Box sx={{ position: 'relative', width: '100vw', height: '100vh' }}>
        {/* Slim vertical bar with buttons - always visible */}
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

          {/* Dataset info Button */}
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

          {/* Tissue Image Button */}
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

          {/* Cells Button */}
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

          {/* Transcripts Button - Only render if available */}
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

          {/* Spacer if needed */}
          <Box sx={{ flexGrow: 1 }} />

          {/* Download current view as image button */}
          <Tooltip title="Download current view as image " placement="right" arrow>
            <IconButton
              onClick={() => handleImageDownload(
                deckRef, datasetGenePanelInfo,
                cellsDataState.cellAnnotationsSelection?.label ?? null, cellsDataState.cellAnnotationsCats, cellAnnotationsColorMap,
                transcriptsViewType, transcriptHeatmapCountRange, transcriptSelection, TRANSCRIPT_COLORS)}
              sx={{
                width: HEADER_HEIGHT,
                height: 48,
                borderRadius: 0,
              }}
            >
              <Icon icon="hugeicons:image-download-02" width={ICON_WIDTH} height={ICON_HEIGHT} />
            </IconButton>
          </Tooltip>

          {/* app version at bottom */}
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


        {/* sidebar main content area */}
        {sidebarVisible && activeSection && (
          <Box sx={{
            position: 'absolute',
            top: 0,
            left: HEADER_HEIGHT,
            zIndex: 999,
            backgroundColor: theme.palette.background.paper,
            borderRadius: 0,
            boxShadow: 3,
            width: '25vw',
            minWidth: '300px',
            maxWidth: '400px',
            height: '100vh',
            maxHeight: 'calc(100vh - 32px)',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
          }}>

            {/* sidebar headers */}
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                p: 2,
              }}
            >
              {/* LEFT SIDE: checkbox + label */}
              <Box sx={{ display: 'flex', alignItems: 'center' }}>
                <Tooltip title="Hide entire layer" placement="bottom" arrow>
                  <span>
                    {activeSection && activeSection !== "dataset-info" && (
                      <Checkbox
                        checked={!!dataVisibility[activeSection]}
                        onChange={(_e, checked) =>
                          handleDataVisibility(activeSection, checked)
                        }
                        size="small"
                        sx={{ p: 0.5, mr: 0.5 }}
                      />
                    )}
                  </span>
                </Tooltip>

                <Typography variant="h6">
                  {activeSection === 'dataset-info' && 'Data info'}
                  {activeSection === 'tissue' && 'Tissue Image Layer'}
                  {activeSection === 'cells' && 'Cells Layer'}
                  {activeSection === 'transcripts' && 'Transcripts Layer'}
                </Typography>
              </Box>

              {/* RIGHT SIDE: close button */}
              <Tooltip title="Hide sidebar" placement="bottom" arrow>
                <IconButton
                  onClick={() => setActiveSection(null)}
                  size="small"
                >
                  <Icon icon="material-symbols-light:close" width={ICON_WIDTH} height={ICON_HEIGHT} />
                </IconButton>
              </Tooltip>
            </Box>


            {/* Scrollable content area */}
            <Box sx={{
              flex: 1,
              overflow: 'auto',
              p: 1,
            }}>

              {/* Dataset info Content */}
              {activeSection === 'dataset-info' && (
                <Box>
                  {DatasetInfoDisplay({ datasetInfo, datasetTranscriptsInfo, datasetGenePanelInfo, datasetConfig }) as React.ReactNode}
                </Box>
              )}

              {/* Tissue Image Content */}
              {activeSection === 'tissue' && (
                <Box sx={{ p: 2 }}>
                  <Box sx={{ mb: 1 }}>
                    <Box>

                      {/* Nuclear (DAPI) - Blue */}
                      <Box>
                        <Box key='dapi' sx={{ display: 'flex', alignItems: 'center', mb: 0 }}>
                          <Box
                            sx={{
                              width: 16,
                              height: 16,
                              borderRadius: '50%',
                              backgroundColor: 'rgb(0, 26, 255)',
                              mr: 1,
                              opacity: 1
                            }}
                          />
                          <Typography
                            variant="body1"
                            sx={{ opacity: 1 }}
                          >Nuclear (DAPI)
                          </Typography>
                        </Box>
                        <Box sx={{ ml: 2, mb: 1 }}>
                          <FormControlLabel control={
                            <Checkbox
                              checked={dapiChannelVisible}
                              onChange={(e) => setDapiChannelVisible(e.target.checked)}
                              size="small"
                              sx={{ p: 0.5, mr: 0.5 }}
                            />
                          } label="Channel visible" />
                          <Box key='dapi' sx={{ display: 'flex', alignItems: 'center', mb: 0.5 }}>
                            <Typography variant="body2" sx={{ mr: 2, whiteSpace: 'nowrap' }}>Contrast limits:</Typography>
                            <Slider
                              value={dapiChannelContrastRange}
                              onChange={(_event, value) => { setDapiChannelContrastRange(value as [number, number]) }}
                              valueLabelDisplay="auto"
                              // getAriaValueText={valuetext}
                              min={contrastSliderMin}
                              max={contrastSliderMax}
                              sx={{ flexGrow: 1 }}
                            />
                          </Box>
                        </Box>
                      </Box>

                      {/* Boundary - Green */}
                      <Box>
                        <Box key='boundary' sx={{ display: 'flex', alignItems: 'center', mb: 0 }}>
                          <Box
                            sx={{
                              width: 16,
                              height: 16,
                              borderRadius: '50%',
                              backgroundColor: 'rgb(7, 245, 59)',
                              mr: 1,
                              opacity: 1
                            }}
                          />
                          <Typography
                            variant="body1"
                            sx={{ opacity: 1 }}
                          >Boundary (ATP1A1/E-Cadherin/CD45)
                          </Typography>
                        </Box>
                        <Box sx={{ ml: 2, mb: 1 }}>
                          <FormControlLabel control={
                            <Checkbox
                              checked={boundaryChannelVisible}
                              onChange={(e) => setBoundaryChannelVisible(e.target.checked)}
                              size="small"
                              sx={{ p: 0.5, mr: 0.5 }}
                            />
                          } label="Channel visible" />
                          <Box key='dapi' sx={{ display: 'flex', alignItems: 'center', mb: 0.5 }}>
                            <Typography variant="body2" sx={{ mr: 2, whiteSpace: 'nowrap' }}>Contrast limits:</Typography>
                            <Slider
                              value={boundaryChannelContrastRange}
                              onChange={(_event, value) => setBoundaryChannelContrastRange(value as [number, number])}
                              valueLabelDisplay="auto"
                              // getAriaValueText={valuetext}
                              min={contrastSliderMin}
                              max={contrastSliderMax}
                              sx={{ flexGrow: 1 }}
                            />
                          </Box>
                        </Box>
                      </Box>


                      {/* Interior - RNA - Red */}
                      <Box>
                        <Box key='interior-rna' sx={{ display: 'flex', alignItems: 'center', mb: 0 }}>
                          <Box
                            sx={{
                              width: 16,
                              height: 16,
                              borderRadius: '50%',
                              backgroundColor: 'rgb(252, 3, 198)',
                              mr: 1,
                              opacity: 1
                            }}
                          />
                          <Typography
                            variant="body1"
                            sx={{ opacity: 1 }}
                          >Interior - RNA (18S)
                          </Typography>
                        </Box>
                        <Box sx={{ ml: 2, mb: 1 }}>
                          <FormControlLabel control={
                            <Checkbox
                              checked={interiorRnaChannelVisible}
                              onChange={(e) => setInteriorRnaChannelVisible(e.target.checked)}
                              size="small"
                              sx={{ p: 0.5, mr: 0.5 }}
                            />
                          } label="Channel visible" />
                          <Box key='dapi' sx={{ display: 'flex', alignItems: 'center', mb: 0.5 }}>
                            <Typography variant="body2" sx={{ mr: 2, whiteSpace: 'nowrap' }}>Contrast limits:</Typography>
                            <Slider
                              value={interiorRnaChannelContrastRange}
                              onChange={(_event, value) => setInteriorRnaChannelContrastRange(value as [number, number])}
                              valueLabelDisplay="auto"
                              // getAriaValueText={valuetext}
                              min={contrastSliderMin}
                              max={contrastSliderMax}
                              sx={{ flexGrow: 1 }}
                            />
                          </Box>
                        </Box>
                      </Box>

                      {/* Interior - Protein - Yellow */}
                      <Box>
                        <Box key='interior-protein' sx={{ display: 'flex', alignItems: 'center', mb: 0 }}>
                          <Box
                            sx={{
                              width: 16,
                              height: 16,
                              borderRadius: '50%',
                              backgroundColor: 'rgb(255, 255, 0)',
                              mr: 1,
                              opacity: 1
                            }}
                          />
                          <Typography
                            variant="body1"
                            sx={{ opacity: 1 }}
                          >Interior - Protein (alphaSMA/Vimentin)
                          </Typography>
                        </Box>
                        <Box sx={{ ml: 2, mb: 1 }}>
                          <FormControlLabel control={
                            <Checkbox
                              checked={interiorProteinChannelVisible}
                              onChange={(e) => setInteriorProteinChannelVisible(e.target.checked)}
                              size="small"
                              sx={{ p: 0.5, mr: 0.5 }}
                            />
                          } label="Channel visible" />
                          <Box key='dapi' sx={{ display: 'flex', alignItems: 'center', mb: 0.5 }}>
                            <Typography variant="body2" sx={{ mr: 2, whiteSpace: 'nowrap' }}>Contrast limits:</Typography>
                            <Slider
                              value={interiorProteinChannelContrastRange}
                              onChange={(_event, value) => setInteriorProteinChannelContrastRange(value as [number, number])}
                              valueLabelDisplay="auto"
                              // getAriaValueText={valuetext}
                              min={contrastSliderMin}
                              max={contrastSliderMax}
                              sx={{ flexGrow: 1 }}
                            />
                          </Box>
                        </Box>
                      </Box>

                    </Box>
                  </Box>
                </Box>
              )}

              {/* Cells Content */}
              {activeSection === 'cells' && (
                <Box sx={{ p: 1 }}>
                  <Box sx={{ mb: 2 }}>
                    <Autocomplete<CellAnnotationOptionType, false, false, false>
                      options={cellAnnotationOptions}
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
                          }));
                          setBinaryPolygonData(null);
                          return;
                        }
                        handleCellAnnotationsChange(_event, newValue.value);
                      }}
                      renderInput={(params) => (
                        <TextField
                          {...params}
                          label="Cell annotations"
                          variant="outlined"
                          placeholder="Select annotations"
                        />
                      )}
                      fullWidth
                      size="small"
                      isOptionEqualToValue={(option, value) => option.value === value.value}
                    />
                    {isLoadingPolygonAnnotations && (<CustomLoadingCircle size={24} text={'Loading cells'}></CustomLoadingCircle>)}
                  </Box>

                  {/* Cell annotations controls */}
                  {cellsDataState.cellAnnotationsCats.length > 0 && (
                    <Box sx={{ mb: 2 }}>
                      <Button
                        variant="outlined" size="small"
                        sx={{ cursor: 'pointer', mb: 2 }}
                        onClick={handleToggleAllCellLayers}
                      >
                        {Object.values(layerVisibility).every(v => v) ? 'Hide All' : 'Show All'}
                      </Button>

                      {/* cell type legend with checkboxes */}
                      <Box sx={{
                        maxHeight: '70vh',
                        overflowY: 'auto',
                        paddingRight: '8px',
                      }}>
                        {
                          cellsDataState.cellAnnotationsCats.map((celltype, idx) => {
                            const color = cellAnnotationsColorMap[idx] || [128, 128, 128, 200];
                            const name = celltype;
                            const positions = cellsDataState.cellAnnotationsCodes[idx];
                            const count = positions.length;
                            const isVisible = layerVisibility[idx] !== false;

                            return (
                              <Box key={name} sx={{ display: 'flex', alignItems: 'center', mb: 0.5 }}>
                                <Checkbox
                                  checked={isVisible}
                                  onChange={(e) => handleCellLayerVisibilityChange(idx, e.target.checked)}
                                  size="small"
                                  sx={{ p: 0.5, mr: 0.5 }}
                                />
                                <Box
                                  sx={{
                                    width: 16,
                                    height: 16,
                                    borderRadius: '50%',
                                    backgroundColor: `rgba(${color.join(',')})`,
                                    border: '1px solid #333',
                                    mr: 1,
                                    opacity: isVisible ? 1 : 0.5,
                                  }}
                                />
                                <Typography
                                  variant="body2"
                                  sx={{ opacity: isVisible ? 1 : 0.5 }}
                                >{name} ({count.toLocaleString()})
                                </Typography>
                              </Box>
                            );
                          })}
                      </Box>

                      <Box sx={{ display: 'flex', alignItems: 'center', mt: 2 }}>
                        <Typography variant="body2" sx={{ fontWeight: 'bold' }}>
                          Total cell polygons:{' '}
                          {sumCellCountsOfVisibleGroups(cellsDataState.cellAnnotationsCodes, layerVisibility).toLocaleString()}
                        </Typography>
                      </Box>
                    </Box>
                  )}


                  <Divider >Cell polygon settings</Divider>

                  {/* Polygon opacity slider */}
                  <Box sx={{ display: 'flex', alignItems: 'center', mt: 2 }}>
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

                  {/* cells layer menus */}
                  <ViewCellPolygonsAsToggle
                    cellsMenuAlignment={cellsMenuAlignment}
                    setCellsMenuAlignment={setCellsMenuAlignment}
                    handleCellsMenuTypeChange={handleCellsMenuTypeChange}
                  />

                  {/* Polygon resolution slider */}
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

                    {/* <Slider
                    value={polygonResolutionLevel}
                    onChange={handlePolygonResolutionChange}
                    aria-label="Polygon resolution"
                    valueLabelDisplay="auto"
                    step={2}
                    min={6}
                    max={48}
                    sx={{ flexGrow: 1 }}
                  /> */}
                  </Box>
                </Box>
              )}

              {/* Transcripts Content (Rendered via Hook) */}
              {activeSection === 'transcripts' && renderTranscriptControls()}
            </Box>
          </Box>
        )}

        <PictureInPictureViewer
          loader={loader.data}
          contrastLimits={imageChannelProps.contrastLimits}
          // Default extension is ColorPaletteExtension so no need to specify it if
          // that is the desired rendering, using the `colors` prop.
          colors={imageChannelProps.colors}
          channelsVisible={imageChannelProps.channelsVisible}
          selections={imageChannelProps.selections}
          height={1080}
          width={1920}
          otherLayers={layers}
          deckBackgroundColor={deckBgColor}
          tissueLayerVisible={tissueLayerVisible}
          isOverviewOn={true}
          ref={deckRef}
          deckProps={{
            tileCacheSize: 128,                  // number of tiles to keep
            maxCacheByteSize: 128 * 1024 * 1024, // 128MB
            useDevicePixels: 1,               // downscale GPU textures
            _typedArrayManagerProps: { poolSize: 4 },
            glOptions: { preserveDrawingBuffer: true }
          }}
        />
        {tooltipContent && (
          <div
            style={{
              position: "absolute",
              left: tooltipPos.x + 10,
              top: tooltipPos.y,
              pointerEvents: "auto", // allow button click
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
            {/* Close Button */}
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
            {/* Content */}
            <div style={{ paddingTop: "20px" }}>{tooltipContent}</div>
          </div>
        )}
      </Box>

      {/* Size legend */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "10px",
          position: "absolute",
          bottom: "10px",
          right: "10px",
          zIndex: "1",
          color: "white",
          backgroundColor: "rgba(0, 0, 0, 0.7)",
          padding: "5px 10px",
          borderRadius: "5px",
          fontSize: "14px",
        }}
      >
        <div id="size-legend-text">
        </div>
        <div
          style={{
            width: '300px',
            height: "10px",
            borderRight: "1px solid white",
            borderLeft: "1px solid white",
            borderBottom: "1px solid white",
          }}
        />
      </div>



    </ThemeProvider>
  );
}

export default App;

export const renderToDOM = (container: HTMLDivElement) => {
  const root = createRoot(container);
  root.render(<App />);
  return root;
};