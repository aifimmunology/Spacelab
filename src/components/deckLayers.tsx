import React, { useState, useEffect, useCallback, useMemo, useRef} from 'react';
import { createRoot } from 'react-dom/client';
import { 
  FormControl, 
  InputLabel, 
  Box, 
  Typography, 
  Slider, 
  CircularProgress,
  Alert ,
  Autocomplete,
  TextField,
  Checkbox,
  Button,
  IconButton,
  Tooltip,
  Badge,
  FormControlLabel,
  ToggleButtonGroup,
  ToggleButton,
  Divider
} from '@mui/material';
import CloseIcon from "@mui/icons-material/Close";
import { Icon } from '@iconify/react';

import { ThemeProvider, createTheme } from '@mui/material/styles';
import CssBaseline from '@mui/material/CssBaseline';

// many of the following are used for rendering DZI in deck.gl. Keep them around for now incase needed later. 
import { OrthographicView } from '@deck.gl/core';
import { TileLayer } from '@deck.gl/geo-layers';
import { BitmapLayer, PolygonLayer, ScatterplotLayer, SolidPolygonLayer,  } from '@deck.gl/layers';
import { GridLayer } from '@deck.gl/aggregation-layers';
import { load } from '@loaders.gl/core';
import { clamp } from '@math.gl/core';

import PictureInPictureViewer from './customViv'
import {getPolygonTooltip, getPolygonInfoOnClick, getCountHeatmapTooltip} from '../utils/functions'

import { openArray, openGroup} from 'zarr';


// types
import type { ImageChannelSelections, TranscriptsDropdownSelectionType, CellAnnotationsColorMap} from '../config/types';

// local imports
import { useDatssetInfo, useDZIMetadata, usePolygonData, useTranscriptPositions, useVivImage} from './dataLoaders';
import { APP_VERSION, ROOT_URL, HEADER_HEIGHT, ICON_HEIGHT, ICON_WIDTH, INITIAL_VIEW_STATE, 
  TRANSCRIPT_COLORS, ANNOTATION_COLORS, contrastSliderMin, contrastSliderMax, polygonResolutionOptions} from '../config/constants';
import {separateGroups, sumCellCountsOfVisibleGroups, getPolygonInfoFromZarr} from '../utils/functions';
import HeaderBar from '../ui/header';
import CustomLoadingCircle from '../ui/loading'
import DatasetInfoDisplay from './info'
import ViewTranscriptsAsToggle from '../ui/transcriptsLayerMenu'
import ViewCellPolygonsAsToggle from '../ui/cellsLayerMenu'

import  {getChannelStats, loadOmeTiff} from '@hms-dbmi/viv';
import { max } from '@math.gl/core/dist/gl-matrix/vec4';

import { saveAs } from "file-saver";
import type { PickingInfo } from "@deck.gl/core";
import type { Deck } from "@deck.gl/core";

//@ts-ignore
async function preloadTiles(loader, concurrency = 4) {
  if (!loader || !loader.series) return;

  const series = loader.series[0]; // choose the first series
  const tiles = series.tiles.flat(); // all tiles in pyramid
  let active = 0;
  let index = 0;

  return new Promise((resolve) => {
    function next() {
      if (index >= tiles.length && active === 0) { //@ts-ignore
        resolve();
        return;
      }
      while (active < concurrency && index < tiles.length) {
        active++;
        const tile = tiles[index++];
        tile.decode().finally(() => {
          active--;
          next();
        });
      }
    }
    next();
  });
}

const url = 'http://localhost:8000/morphology_focus_bioformats.ome.tif'; // OME-TIFF
// const url = 'http://localhost:8000/output_pyramid.ome.tif ';


// specify some object types
interface AppProps {
  polygonData?: number[][];
  autoHighlight?: boolean;
  onTilesLoad?: () => void;
}


// hooks
const useTranscriptNames = () => {
  const [transcriptNames, setTranscriptNames] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let isMounted = true;

    const fetchTranscriptNames = async () => {
      try {
        const response = await fetch(`${ROOT_URL}/transformed_transcripts.zarr/positions/.zattrs`);
        
        if (!response.ok) {
          throw new Error(`Failed to fetch attributes: ${response.statusText}`);
        }

        const attrs = await response.json();
        const geneNames = attrs['gene_names'] || ['No transcripts'];

        if (isMounted) {
          setTranscriptNames(geneNames);
        }
      } catch (err) {
        if (isMounted) {
          setError('Failed to read transcript names');
        }
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    };

    fetchTranscriptNames();

    return () => {
      isMounted = false;
    };
  }, []);

  return { transcriptNames, loading, error };
};

// memoized tooltip function
const getTooltip = (info: any) => {
  if (info.tile && info.bitmap) {
    const { x, y, z } = info.tile.index;
    return `tile: x: ${x}, y: ${y}, z: ${z}\n(${info.bitmap.pixel[0]},${info.bitmap.pixel[1]}) in ${info.bitmap.size.width}x${info.bitmap.size.height}`;
  }
  
  if (info.object && info.layer && info.layer.id === 'polygon') {
    return `${info.object.annotationKey}: ${info.object.annotation}`;
  }
  
  if (info.object && info.layer && info.layer.id === 'scatterplot') {
    const point = info.object;
    return `Point at [${point.position[0]}, ${point.position[1]}]\nSize: ${point.size}`;
  }
  
  return null;
};



// main app component
const App: React.FC<AppProps> = ({
  autoHighlight = true,
  onTilesLoad
}) => {

  const [loader, setLoader]= useState(null);
  const [autoProps, setAutoProps] = useState(null);

  useEffect(() => {
    let mounted = true;
    loadOmeTiff(url)
      .then(loader => {
        if (!mounted) return;
        //@ts-ignore
        setLoader(loader);

        // preload a few tiles in parallel
        preloadTiles(loader, 4).then(() => {
          console.log('initial tiles preloaded');
        });
      })
      .catch(err => console.error('OME-TIFF load error:', err));

    return () => { mounted = false; };
  }, []);


  //@ts-ignore
  async function computeProps(loader){
    if (!loader) return null;
    // use lowest level of image pyramid to calculate stats.
    const source = loader.data[loader.data.length - 1];
    const stats = await Promise.all(imageChannelProps.selections.map(async selection => {
      const raster = await source.getRaster({ selection });
      return getChannelStats(raster.data);
    }));
    // These are calculated bounds for the contrastLimits
    // that could be used for display purposes.
    // domains = stats.map(stat => stat.domain);
    return imageChannelProps
  }
  
  useEffect(() => {
    //@ts-ignore
    computeProps(loader).then(setAutoProps)
  }, [loader])



  // states: ui
  const [isLoadingPolygonAnnotations, setIsLoadingPolygonAnnotations] = useState(false);
  const [sidebarVisible, setSidebarVisible] = useState(true);
  const [activeSection, setActiveSection] = useState(null); // 'tissue', 'cells', 'transcripts', or null
  const {datasetInfo, datasetTranscriptsInfo, datasetGenePanelInfo} = useDatssetInfo();


  const deckRef = useRef<{ deck: Deck }>(null);

  const handleDownload = (cellAnnotationsCats: string[], cellAnnotationsColorMap: CellAnnotationsColorMap, transcriptSelection: TranscriptsDropdownSelectionType, TRANSCRIPT_COLORS: number[][]) => {
    console.log(transcriptSelection)
    if (!deckRef.current) {console.warn('No deck instance found');return;}
    const deck = deckRef.current;
    console.log('Deck instance:', deckRef);
    //@ts-ignore
    const canvas = deck.getCanvas() as HTMLCanvasElement;
    console.log('Canvas element:', canvas);
    if (!canvas) return;

    // Ensure latest frame
    //@ts-ignore
    // deck.redraw(true);

    const merged = document.createElement("canvas");
    merged.width = canvas.width;
    merged.height = canvas.height;

    const ctx = merged.getContext("2d");
    if (!ctx) return;

    ctx.drawImage(canvas, 0, 0);


    // Draw the size legend
    const legend = document.getElementById("size-legend-text");
    if (legend) {
      const legendRect = legend.getBoundingClientRect();

      // Adjust position to match the canvas coordinates
      const parentRect = canvas.getBoundingClientRect();
      const x = legendRect.left - parentRect.left;
      const y = legendRect.top - parentRect.top;

      const legendX = canvas.width - 320; // example: 10px from right
      const legendY = canvas.height - 50; // example: 10px from bottom
      const legendWidth = 300;
      const legendHeight = 10;

      // Draw background
      ctx.fillStyle = "rgba(38, 38, 38, 0.9)";
      ctx.fillRect(legendX - 85, legendY - 5, legendWidth + 90, legendHeight + 14); // padding

      // Draw text
      ctx.fillStyle = "white";
      ctx.font = "14px sans-serif";
      ctx.textBaseline = "top";
      ctx.fillText(legend.textContent || "", legendX - 80, legendY);

      // Draw the bar
      ctx.strokeStyle = "white";
      ctx.lineWidth = 1;

      // Left side
      ctx.beginPath();
      ctx.moveTo(legendX, legendY);
      ctx.lineTo(legendX, legendY + legendHeight);
      ctx.stroke();

      // Right side
      ctx.beginPath();
      ctx.moveTo(legendX + legendWidth, legendY);
      ctx.lineTo(legendX + legendWidth, legendY + legendHeight);
      ctx.stroke();

      // Bottom
      ctx.beginPath();
      ctx.moveTo(legendX, legendY + legendHeight);
      ctx.lineTo(legendX + legendWidth, legendY + legendHeight);
      ctx.stroke();
    }

    // draw legends
    ctx.fillStyle = "rgba(38, 38, 38, 0.9)";
    ctx.fillRect(0, 0, canvas.width*0.15, canvas.height); // padding

    ctx.fillStyle = "white";
    ctx.font = "20px sans-serif";
    ctx.textBaseline = "top";
    ctx.fillText("Cell annotations", 20, 20);
    
    // ctx.beginPath();
    // ctx.moveTo(legendX, legendY + legendHeight);
    // ctx.lineTo(legendX + legendWidth, legendY + legendHeight);
    // ctx.stroke();

    // begin adding cells
    cellAnnotationsCats.map((celltype, idx) => {

      const color = cellAnnotationsColorMap[celltype] || [128, 128, 128, 200];
      const name = celltype;
      const boxSize = 15;
      const x = 20;
      const y = 60 + idx * 25;
      // color box
      ctx.fillStyle = `rgba(${color[0]}, ${color[1]}, ${color[2]})`;
      ctx.fillRect(x, y, boxSize, boxSize);
      // text
      ctx.fillStyle = "white";
      ctx.font = "14px sans-serif";
      ctx.textBaseline = "top";
      ctx.fillText(name, x + boxSize + 10, y+2);

    });

    ctx.fillStyle = "white";
    ctx.font = "20px sans-serif";
    ctx.textBaseline = "top";
    ctx.fillText("Transcripts", 20, canvas.height*0.5);

    // begin adding transcripts
    transcriptSelection.map((selected, idx) => {
      const color = TRANSCRIPT_COLORS[idx % TRANSCRIPT_COLORS.length];
      const name = selected.label;
      
      const boxSize = 15;
      const x = 20;
      const y = canvas.height*0.5+40 + idx * 25;
      // color box
      ctx.fillStyle = `rgba(${color[0]}, ${color[1]}, ${color[2]})`;
      ctx.beginPath();
      ctx.roundRect(x, y, boxSize, boxSize, 50);
      ctx.fill()
      // text
      ctx.fillStyle = "white";
      ctx.font = "14px sans-serif";
      ctx.textBaseline = "top";
      ctx.fillText(name, x + boxSize + 10, y+2);

    });
    
    merged.toBlob((blob) => {
      if (blob) saveAs(blob, "DeckGL.png");
    });
    console.log('Download initiated');

    return;
  };


  // initial state (no top-level mutable let)
  const initialDataVisibility = {
    tissue: true,
    cells: true,
    transcripts: true,
  };

  const [dataVisibility, setDataVisibility] = useState<Record<string, boolean>>(initialDataVisibility);
  const [tissueLayerVisible, setTissueLayerVisible] = useState(true);
  const [cellsLayerVisible, setCellsLayerVisible] = useState(true);
  const [transcriptsLayerVisible, setTranscriptsLayerVisible] = useState(true);


  const handleDataVisibility = useCallback((key: string, checked: boolean) => {
    // ugly but hey, it's simple and works
    if (key === 'tissue') {
      setTissueLayerVisible(checked);
    } else if (key === 'cells') {
      setCellsLayerVisible(checked);
    } else if (key === 'transcripts') {
      setTranscriptsLayerVisible(checked);
    }
    setDataVisibility(prev => ({ ...prev, [key]: checked }));
  }, []);


  // states: image
  // const [channelSelections, setChannelSelections] = useState(imageChannelProps.selections);
  const [dapiChannelVisible, setDapiChannelVisible] = useState(true);
  const [boundaryChannelVisible, setBoundaryChannelVisible] = useState(true);
  const [interiorRnaChannelVisible, setInteriorRnaChannelVisible] = useState(true);
  const [interiorProteinChannelVisible, setInteriorProteinChannelVisible] = useState(true);

  const [dapiChannelContrastRange, setDapiChannelContrastRange] = useState([1000,3100]);
  const [boundaryChannelContrastRange, setBoundaryChannelContrastRange] = useState([100,7000]);
  const [interiorRnaChannelContrastRange, setInteriorRnaChannelContrastRange] = useState([1000,4800]);
  const [interiorProteinChannelContrastRange, setInteriorProteinChannelContrastRange] = useState([100,6000]);

  // states: polygons
  const [cellAnnotations, setCellAnnotations] = useState<string>(); // Selected annotation key
  const [cellAnnotationsSelection, setCellAnnotationsSelection] = useState<string>(); // Actual annotation data
  const [cellAnnotationsCodes, setCellAnnotationsCodes] = useState<Uint8Array>(new Uint8Array); // Actual annotation data
  const [cellAnnotationsCats, setCellAnnotationsCats] = useState<string[]>([]); // Actual annotation data
  const [polygonOpacity, setPolygonOpacity] = useState(0.7);
  const [layerVisibility, setLayerVisibility] = useState<Record<number, boolean>>({});
  const [selectedPolygonIndex, setSelectedPolygonIndex] = useState<number | null>(null);
  const [cellsMenuAlignment, setCellsMenuAlignment] = useState<string>('solid');
const [polygonResolutionLevel, setPolygonResolutionLevel] = useState<string>("medium");

  const handleCellsMenuTypeChange = (
    event: React.MouseEvent<HTMLElement>,
    newAlignment: string,
  ) => {
    if (newAlignment !== null) {
      setCellsMenuAlignment(newAlignment);
    }
  };

  // states: transcripts
  const [transcriptSelection, setTranscriptSelection] = useState<TranscriptsDropdownSelectionType>([]);
  const [transcriptPointSize, setTranscriptPointSize] = useState(1);
  const [transcriptsViewType, setTranscriptsViewType] = useState<string>('points');
  const [heatmapOpacity, setHeatmapOpacity] = useState<number>(0.8);
  const [heatmapGridSize, setHeatmapGridSize] = useState<number>(30);

  const [zoomInfo, setZoomInfo] = useState({});
  const [tooltipContent, setTooltipContent] = useState<React.ReactNode>(null);
  const [tooltipPos, setTooltipPos] = useState({ x: 0, y: 0 });

  const [transcriptHeatmapCountRange, setTranscriptHeatmapCountRange] = useState<[number, number]>([0, 1]);

  // transcript menu toggle (points vs heatmap)
  const [transcriptsMenuAlignment, setTranscriptsMenuAlignment] = React.useState('points');

  const handleTranscriptsMenuTypeChange = (
    event: React.MouseEvent<HTMLElement>,
    newAlignment: string,
  ) => {
    if (newAlignment !== null) {
      setTranscriptsMenuAlignment(newAlignment);
      setTranscriptsViewType(newAlignment);
    }
  };

  // hooks
  const { dimensions, loading: metadataLoading, error: metadataError } = useDZIMetadata();
  const { obsKeysForPlottingAnnotations, polygonOffset, polygonCoords, loading: polygonLoading, error: polygonError } = usePolygonData(ROOT_URL);
  const { transcriptNames, loading: transcriptNamesLoading, error: transcriptNamesError } = useTranscriptNames();
  const { transcriptPositions, loading: transcriptPositionsLoading, error: transcriptPositionsError } = useTranscriptPositions(ROOT_URL, transcriptSelection);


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

const handlePolygonClick = async (info: any, ROOT_URL: string) => {
  if (!info.object) {
    setTooltipContent(null);
    setSelectedPolygonIndex(null);
    return;
  }

  setTooltipContent(<CustomLoadingCircle  size={14} text="Loading cell info " />);
  setTooltipPos({ x: info.x, y: info.y });
  setSelectedPolygonIndex(info.object);

  const polyInfo = await getPolygonInfoFromZarr(info.index, ROOT_URL);

  setTooltipContent(
    <div>
      <div dangerouslySetInnerHTML={{ __html: polyInfo }} />
      <div style={{ marginTop: "6px", opacity: 0.7 }}>
        Layer: {info.layer.id}
      </div>
    </div>
  );
};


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



  // initialize layer visibility when cell annotations change
  useEffect(() => {
    if (cellAnnotationsCats.length > 0) {
      const initialVisibility: Record<number, boolean> = {};
      cellAnnotationsCats.forEach((_, idx) => {
        initialVisibility[idx] = true; // all layers visible by default
      });
      setLayerVisibility(initialVisibility);
    }
  }, [cellAnnotationsCats]);


  // event handlers
  const handleCellAnnotationsDropdownChange = useCallback((event: any) => {
    setCellAnnotationsSelection(event.target.value);
  }, []);

  const handleOpacityChange = useCallback((event: any, value: number | number[]) => {
    setPolygonOpacity(value as number);
  }, []);


const handlePolygonResolutionChange = useCallback(
  (_event: React.MouseEvent<HTMLElement>, value: string| null) => {
    if (value !== null) {
      setPolygonResolutionLevel(value);
    }
  },
  []
);


  const handleTranscriptDropdownChange = useCallback((event: any) => {
    setTranscriptSelection(event.target.value);
  }, []);

  // const handleTissueImageChannelChange = useCallback((channel: string, visible: boolean) => {
  //   setChannelSelections({channel, visible});

  // }, []);


  const handleCellLayerVisibilityChange = useCallback((layerIndex: number, visible: boolean) => {
    setLayerVisibility(prev => ({
      ...prev,
      [layerIndex]: visible
    }));
  }, []);

  const handleToggleAllCellLayers = useCallback(() => {
    const allVisible = Object.values(layerVisibility).every(visible => visible);
    const newVisibility: Record<number, boolean> = {};
    cellAnnotationsCats.forEach((_, idx) => {
      newVisibility[idx] = !allVisible;
    });
    setLayerVisibility(newVisibility);
  }, [layerVisibility, cellAnnotationsCats]);


  const handleCellAnnotationsChange = async (_: any, selectedKey: string) => {

    try {
      let cats: string[] = [];
      let codeData: Uint8Array = new Uint8Array;

      if (selectedKey !== 'None') {
        // get data from zarr based on cell type selection
        setIsLoadingPolygonAnnotations(true);
        const obsAttrs = await openGroup(`${ROOT_URL}/cell_info.zarr/obs/${selectedKey}/`);
        const attrs = await obsAttrs.attrs.asObject();
        cats = attrs['categories'];   

        const codeArr = await openArray({store: `${ROOT_URL}/cell_info.zarr/obs/${selectedKey}/codes/`});
        const codes = await codeArr.get(null) as unknown as {data: Uint8Array};
        codeData = codes.data

      } else {
        const obsAttrs = await openGroup(`${ROOT_URL}/cells.zarr/`);
        const attrs = await obsAttrs.attrs.asObject();
        cats = ['All cells']
        codeData = new Uint8Array(attrs['number_cells'])
      }

      setCellAnnotations(selectedKey);
      setCellAnnotationsCats(cats);
      setCellAnnotationsCodes(codeData);
    } catch (error) {
      console.error('Failed to fetch cell annotation data:', error);
    } finally {
      setIsLoadingPolygonAnnotations(false);
    }
  };



// DECLGL LAYERS //

// polygon prep
const numColors = ANNOTATION_COLORS.length;

// for colors
const cellAnnotationsColorMap = {} as CellAnnotationsColorMap;
for (let i = 0, len = cellAnnotationsCats.length; i < len; i++) {
  cellAnnotationsColorMap[cellAnnotationsCats[i]] = ANNOTATION_COLORS[i % numColors];
}

// precalculate polygon geometry constants
let half = Math.floor(polygonOffset / 2);
if (half % 2 !== 0) {
  half += 1;
}

// split out data by annotation code
const separatedCellAnnotationsCodes = useMemo(
  () => separateGroups(cellAnnotationsCodes),
  [cellAnnotationsCodes]  
);

// cache annotations to avoid repeated lookups
const annotationCache = {} as any; 


// actual polygon deck layer
// precalc downsampled polygons once outside of the layer
const downsampledPolygonData = useMemo(() => {
  if (!polygonCoords || !polygonOffset) return null;
  //@ts-ignore
  const nVerts = polygonResolutionOptions[polygonResolutionLevel][0]; //@ts-ignore
  const step = polygonResolutionOptions[polygonResolutionLevel][1];
  
  // if high res, nthing to do
  if (nVerts === polygonOffset) {
    return { data: polygonCoords, vertCount: polygonOffset }
  }
  
  const numPolygons = polygonCoords.length / polygonOffset;
  const downsampled = new Float32Array(numPolygons * nVerts);
  
  for (let polyIdx = 0; polyIdx < numPolygons; polyIdx++) {
    const srcStart = polyIdx * polygonOffset;
    const dstStart = polyIdx * nVerts;
    
    // first point
    downsampled[dstStart] = polygonCoords[srcStart];
    downsampled[dstStart + 1] = polygonCoords[srcStart + 1];
    
    // middle points
    let j = 2;
    for (let i = step; j < nVerts - 1; i += step, j += 2) {
      downsampled[dstStart + j] = polygonCoords[srcStart + i];
      downsampled[dstStart + j + 1] = polygonCoords[srcStart + i + 1];
    }
    
    // close polygon
    downsampled[dstStart + nVerts - 2] = downsampled[dstStart];
    downsampled[dstStart + nVerts - 1] = downsampled[dstStart + 1];
  }
  
  return { data: downsampled, vertCount: nVerts };
}, [polygonCoords, polygonOffset, polygonResolutionLevel]);


// create the polygon layer
const polygonLayers = useMemo(() => {
  if (!polygonCoords || !downsampledPolygonData) return null;
  const polyLayers = [];
  
  const { data: polyData, vertCount } = downsampledPolygonData;

  for (const key in separatedCellAnnotationsCodes) {
    const indices = separatedCellAnnotationsCodes[key];
    const keyInt = parseInt(key);
    
    if (layerVisibility[keyInt] === false) continue;
    
    if (!(keyInt in annotationCache)) {
      annotationCache[keyInt] = cellAnnotationsCats[keyInt];
    }
    const annotationValue = annotationCache[keyInt];
    const fillColor = cellAnnotationsColorMap[annotationValue] || [128, 128, 128, 200];

    if (cellsMenuAlignment === 'solid') {
      polyLayers.push(new SolidPolygonLayer({
        id: `solid-${annotationValue}`,
        data: indices,
        visible: cellsLayerVisible,
        getPolygon: (index) => {
          const start = index * vertCount;
          return polyData.slice(start, start + vertCount);
        },
        getFillColor: fillColor as any,
        getLineColor: fillColor as any,
        opacity: polygonOpacity,
        filled: true,
        stroked: false,
        lineWidthMinPixels: 1,
        positionFormat: 'XY',
        pickable: true,
        _normalize: false,
        autoHighlight: true,
        useDevicePixels: false,
        onHover: (info) => getPolygonTooltip(info), //@ts-ignore
        onClick: (info) => handlePolygonClick(info, ROOT_URL),
        updateTriggers: {
          getPolygon: [downsampledPolygonData],
          getFillColor: [cellAnnotations],
          getLineColor: [cellAnnotations],
        }
      }));
    } else {
      polyLayers.push(new PolygonLayer({
        id: `outline-${annotationValue}`,
        data: indices,
        visible: cellsLayerVisible,
        getPolygon: (index) => {
          const start = index * vertCount;
          return polyData.slice(start, start + vertCount);
        },
        getLineColor: fillColor as any,
        opacity: polygonOpacity,
        filled: false,
        lineWidthMinPixels: 2,
        positionFormat: 'XY',
        pickable: true,
        _normalize: false,
        autoHighlight: true,
        useDevicePixels: false,
        onHover: (info) => getPolygonTooltip(info), //@ts-ignore
        onClick: (info) => handlePolygonClick(info, ROOT_URL),
        updateTriggers: {
          getPolygon: [downsampledPolygonData],
          getLineColor: [cellAnnotations],
        }
      }));
    }
  }

  return polyLayers;
}, [downsampledPolygonData, polygonOpacity, cellAnnotations, 
    cellAnnotationsCodes, cellAnnotationsCats, layerVisibility, 
    cellsMenuAlignment, cellsLayerVisible]);



// transcripts layer
// memoized layers for multi transcripts (points or heatmap based on transcriptsViewType)
const transcriptLayers = useMemo(() => {
  if (!transcriptPositions || transcriptPositions.length === 0) return [];

  if (transcriptsViewType === 'heatmap') {
    // default to first selected transcript for heat map for now
    const firstTranscriptPositions = transcriptPositions[0];
    if (!firstTranscriptPositions || firstTranscriptPositions.length === 0) return [];

    const pointCount = firstTranscriptPositions.length / 2;
    
    return [
      new GridLayer({
        id: 'transcript-grid-layer',
        data: { length: pointCount },
        visible: transcriptsLayerVisible,
        getPosition: (d, { index }) => [
          firstTranscriptPositions[index * 2],
          firstTranscriptPositions[index * 2 + 1]
        ],
        cellSize: heatmapGridSize, 
        elevationScale: 0,
        extruded: false,
        colorRange: [
          [68, 1, 84, Math.round(255 * heatmapOpacity)],   
          [62, 74, 137, Math.round(255 * heatmapOpacity)],
          [38, 130, 142, Math.round(255 * heatmapOpacity)],
          [39, 176, 105, Math.round(255 * heatmapOpacity)],
          [224, 227, 30, Math.round(255 * heatmapOpacity)]
        ],
        pickable: true,
        upperPercentile: 100,
        coverage: 1,
        updateTriggers: {
          getFillColor: heatmapOpacity,  
          cellSize: heatmapGridSize     
        },
        //@ts-ignore
        onHover: (info: any) => getCountHeatmapTooltip(info, transcriptNames[0]),

        // callback which retrieves the min/max counts after aggregations are calculated. Used in color scale legend. 
        onSetColorDomain: ([min, max]) => {setTranscriptHeatmapCountRange([min, max])}
      })
    ];
      } else {
        
        return transcriptPositions.map((positions, transcriptIndex) => {
          if (positions.length === 0) return null;

          const pointCount = positions.length / 2;

          return new ScatterplotLayer({
            id: `scatterplot-transcript-${transcriptIndex}`,
            data: { length: pointCount },
            visible: transcriptsLayerVisible,
            getPosition: (d, { index }) => [
              positions[index * 2],
              positions[index * 2 + 1]
            ],
            getFillColor: TRANSCRIPT_COLORS[transcriptIndex % TRANSCRIPT_COLORS.length] as any,
            filled: true,
            radiusScale: transcriptPointSize,
            radiusMinPixels: 1,
            getRadius: 0.25,
            lineWidthMinPixels: 1,
            pickable: false,
            antialiasing: false,
            updateTriggers: {
              radiusScale: transcriptPointSize,
            }
          });
        }).filter(Boolean); // remove null layers
      }
    }, [transcriptPositions, transcriptPointSize, transcriptsViewType, heatmapOpacity, heatmapGridSize, transcriptsLayerVisible]);

  // memoized array of all layers
  const layers = useMemo(() => {
    const layerArray = [];
    
    // if (tileLayer) layerArray.push(tileLayer);

    if (polygonLayers) {
      if (Array.isArray(polygonLayers)) {
        layerArray.push(...polygonLayers);
      } else {
        layerArray.push(polygonLayers);
      }
    }

    if (transcriptLayers) {
      if (Array.isArray(transcriptLayers)) {
        layerArray.push(...transcriptLayers);
      } else {
        layerArray.push(transcriptLayers);
      }
    }
    
    return layerArray;
  // }, [tileLayer, polygonLayers, transcriptLayers]);
  }, [ polygonLayers, transcriptLayers]);

  // some error handling
  if (metadataError || polygonError || transcriptNamesError || transcriptPositionsError) {
    return (
      <Box sx={{ p: 2 }}>
        <Alert severity="error">
          {metadataError || polygonError || transcriptNamesError || transcriptPositionsError}
        </Alert>
      </Box>
    );
  }

  // loading state
  // if (metadataLoading || polygonLoading || transcriptNamesLoading) {
  if ( polygonLoading || transcriptNamesLoading) {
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
    <HeaderBar theme={theme} mode={mode} setMode={setMode} />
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
            onClick={() => setActiveSection(activeSection === 'dataset-info' ? null : 'dataset-info' as any)}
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
        
        <Box sx={{width: HEADER_HEIGHT, borderBottom:`1px solid ${theme.palette.divider}`}}> </Box>

        {/* Tissue Image Button */}
        <Tooltip title="Tissue image layer" placement="right" arrow>
          <IconButton
            onClick={() => setActiveSection(activeSection === 'tissue' ? null : 'tissue' as any)}
            sx={{
              width: HEADER_HEIGHT ,
              height: 48 ,
              borderRadius: 0,
              backgroundColor: activeSection === 'tissue' ? theme.palette.primary.main : 'transparent',
              color: activeSection === 'tissue' ? theme.palette.primary.contrastText : theme.palette.text.primary,
              '&:hover': {
                backgroundColor: activeSection === 'tissue' ? theme.palette.primary.dark : theme.palette.action.hover,
              },
            }}
          >
            <Icon icon="material-symbols-light:image-outline" width={ICON_WIDTH} height={ICON_HEIGHT} />
          </IconButton>
        </Tooltip>

        {/* Cells Button */}
        <Tooltip title="Cells layer" placement="right" arrow>
          <IconButton
            onClick={() => setActiveSection(activeSection === 'cells' ? null : 'cells' as any)}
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
            <Badge badgeContent={cellAnnotationsSelection? 1:0} color="primary">
              <Icon icon="material-symbols-light:scatter-plot-outline" width={ICON_WIDTH} height={ICON_HEIGHT} />
            </Badge>
          </IconButton>
        </Tooltip>

        {/* Transcripts Button */}
        <Tooltip title="Transcripts layer" placement="right" arrow>
          <IconButton
            onClick={() => setActiveSection(activeSection === 'transcripts' ? null : 'transcripts' as any)}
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

        {/* Spacer if needed */}
        <Box sx={{ flexGrow: 1 }} />

        {/* Download current view as image button */}
        <Tooltip title="Download current view as image " placement="right" arrow>
          <IconButton
            onClick={() => handleDownload(cellAnnotationsCats, cellAnnotationsColorMap, transcriptSelection, TRANSCRIPT_COLORS)}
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
          width: '22vw',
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
              <Checkbox
                checked={!!dataVisibility[activeSection]}
                onChange={(_e, checked) => handleDataVisibility(activeSection, checked)}
                size="small"
                sx={{ p: 0.5, mr: 0.5 }}
              />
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
                  {DatasetInfoDisplay({datasetInfo, datasetTranscriptsInfo, datasetGenePanelInfo}) as any}
              </Box>
            )}

            {/* Tissue Image Content */}
            {activeSection === 'tissue' && (
              <Box sx={{ p: 2 }}>
                <Box sx={{ mb: 1 }}>
                  <Box>

                    {/* Nuclear (DAPI) - Blue */}
                    <Box>
                      <Box key='dapi' sx={{ display: 'flex', alignItems: 'center', mb: 0}}>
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
                          sx={{ opacity: 1}}
                        >Nuclear (DAPI)
                        </Typography>
                      </Box>
                      <Box sx={{ml:2, mb:1}}>
                        <FormControlLabel control={
                          <Checkbox
                            checked={dapiChannelVisible}
                            onChange={(e) => setDapiChannelVisible(e.target.checked)}
                            size="small"
                            sx={{ p: 0.5, mr: 0.5 }}
                          />
                        } label="Channel visible" />
                        <Box key='dapi' sx={{ display: 'flex', alignItems: 'center', mb: 0.5}}>
                          <Typography variant="body2" sx={{ mr: 2, whiteSpace: 'nowrap'}}>Contrast limits:</Typography>
                          <Slider
                            value={dapiChannelContrastRange}
                            //@ts-ignore
                            onChange={(e) => setDapiChannelContrastRange(e.target.value)}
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
                      <Box key='boundary' sx={{ display: 'flex', alignItems: 'center', mb: 0}}>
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
                          sx={{ opacity: 1}}
                        >Boundary (ATP1A1/E-Cadherin/CD45)
                        </Typography>
                      </Box>
                      <Box sx={{ml:2, mb:1}}>
                        <FormControlLabel control={
                          <Checkbox
                            checked={boundaryChannelVisible}
                            onChange={(e) => setBoundaryChannelVisible(e.target.checked)}
                            size="small"
                            sx={{ p: 0.5, mr: 0.5 }}
                          />
                        } label="Channel visible" />
                        <Box key='dapi' sx={{ display: 'flex', alignItems: 'center', mb: 0.5}}>
                          <Typography variant="body2" sx={{ mr: 2, whiteSpace: 'nowrap'}}>Contrast limits:</Typography>
                          <Slider
                            value={boundaryChannelContrastRange}
                            //@ts-ignore
                            onChange={(e) => setBoundaryChannelContrastRange(e.target.value)}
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
                      <Box key='interior-rna' sx={{ display: 'flex', alignItems: 'center', mb: 0}}>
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
                          sx={{ opacity: 1}}
                        >Interior - RNA (18S)
                        </Typography>
                      </Box>
                      <Box sx={{ml:2, mb:1}}>
                        <FormControlLabel control={
                          <Checkbox
                            checked={interiorRnaChannelVisible}
                            onChange={(e) => setInteriorRnaChannelVisible(e.target.checked)}
                            size="small"
                            sx={{ p: 0.5, mr: 0.5 }}
                          />
                        } label="Channel visible" />
                        <Box key='dapi' sx={{ display: 'flex', alignItems: 'center', mb: 0.5}}>
                          <Typography variant="body2" sx={{ mr: 2, whiteSpace: 'nowrap'}}>Contrast limits:</Typography>
                          <Slider
                            value={interiorRnaChannelContrastRange}
                            //@ts-ignore
                            onChange={(e) => setInteriorRnaChannelContrastRange(e.target.value)}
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
                      <Box key='interior-protein' sx={{ display: 'flex', alignItems: 'center', mb: 0}}>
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
                          sx={{ opacity: 1}}
                        >Interior - Protein (alphaSMA/Vimentin)
                        </Typography>
                      </Box>
                      <Box sx={{ml:2, mb:1}}>
                        <FormControlLabel control={
                          <Checkbox
                            checked={interiorProteinChannelVisible}
                            onChange={(e) => setInteriorProteinChannelVisible(e.target.checked)}
                            size="small"
                            sx={{ p: 0.5, mr: 0.5 }}
                          />
                        } label="Channel visible" />
                        <Box key='dapi' sx={{ display: 'flex', alignItems: 'center', mb: 0.5}}>
                          <Typography variant="body2" sx={{ mr: 2, whiteSpace: 'nowrap'}}>Contrast limits:</Typography>
                          <Slider
                            value={interiorProteinChannelContrastRange}
                            //@ts-ignore
                            onChange={(e) => setInteriorProteinChannelContrastRange(e.target.value)}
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
              <Box sx={{p:1}}>
                <Box sx={{ mb: 2 }}>
                  <Autocomplete
                    options={['CellTypist_predicted_labels', 'cluster_cellcharter', 'segmentation_method', 'sample'].map((name: any, idx: number) => ({ label: name, value: name}))}
                    onChange={(_: any, newValue: any) => {
                      if (!newValue) {
                        newValue = {label: 'None', value: 'None'}
                      }
                      setCellAnnotationsSelection(newValue)
                      handleCellAnnotationsChange(_, newValue.value);
                    }} 
                    value={cellAnnotationsSelection as unknown as {label: string, value: string}}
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
                  />
                  {isLoadingPolygonAnnotations && (<CustomLoadingCircle size={24} text={'Loading cells'}></CustomLoadingCircle>)}              
              </Box>

                {/* Cell annotations controls */}
                {cellAnnotationsCats.length > 0 && (
                  <Box sx={{ mb: 2 }}>
                    <Button
                      variant="outlined" size="small"
                      sx={{ cursor: 'pointer', mb: 2 }}
                      onClick={handleToggleAllCellLayers}
                    >
                      {Object.values(layerVisibility).every(v => v) ? 'Hide All' : 'Show All'}
                    </Button>
                    
                    <Box sx={{
                      maxHeight: '70vh', 
                      overflowY: 'auto',
                      paddingRight: '8px',
                    }}>
                      {cellAnnotationsCats.map((celltype, idx) => {
                        const color = cellAnnotationsColorMap[celltype] || [128, 128, 128, 200];
                        const name = celltype;
                        const positions = separatedCellAnnotationsCodes[idx] || [];
                        const count = positions.length;
                        const isVisible = layerVisibility[idx] !== false;

                        return (
                          <Box key={name} sx={{ display: 'flex', alignItems: 'center', mb: 0.5}}>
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
                        {sumCellCountsOfVisibleGroups(separatedCellAnnotationsCodes, layerVisibility).toLocaleString()}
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
                    value={polygonResolutionLevel}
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

            {/* Transcripts Content */}
            {activeSection === 'transcripts' && (
              <Box sx={{p:1}}>
                <Box sx={{ mb: 2 }}>
                  <FormControl fullWidth size="small">
                    <InputLabel id="transcripts-dropdown-label"></InputLabel>
                    <Autocomplete
                      multiple
                      options={transcriptNames.map((name, idx) => ({ label: name, value: idx }))}
                      value={transcriptSelection || []}
                      onChange={(_, newValue) => {
                        setTranscriptSelection(newValue as any);
                      }} 
                      getOptionLabel={(option) => option.label}
                      isOptionEqualToValue={(option, value) => option.value === value.value}
                      renderInput={(params) => (
                        <TextField
                          {...params}
                          label="Genes"
                          variant="outlined"
                          disabled={transcriptNamesLoading}
                          placeholder="Select Genes"
                        />
                      )}
                      disabled={transcriptNamesLoading}
                      fullWidth
                      size="small"
                    />
                  </FormControl>
                </Box>

                {/* Transcripts legend */}
                <Box sx={{ mb: 2 }}>
                  <Box sx={{ mb: 2 }}>
                    {transcriptSelection.map((selected, idx) => {
                      const color = TRANSCRIPT_COLORS[idx % TRANSCRIPT_COLORS.length];
                      const name = selected.label;
                      const positions = transcriptPositions[idx] || [];
                      const count = positions.length ? positions.length / 2 : 0;
                      const isLoading = transcriptPositions[idx] === undefined;
                      
                      // check if this transcript is displayed in heatmap 
                      const isHeatmapMode = transcriptsViewType === 'heatmap';
                      const isFirstTranscript = idx === 0;
                      const isDisplayedInHeatmap = isHeatmapMode && isFirstTranscript;
                      const isGreyedOut = isHeatmapMode && !isFirstTranscript;

                      return (
                        <Box key={name} sx={{ display: 'flex', alignItems: 'center', mb: 1 }}>
                          <Box
                            sx={{
                              width: 16,
                              height: 16,
                              borderRadius: '50%',
                              backgroundColor: isGreyedOut 
                                ? 'rgba(128, 128, 128, 0.3)' 
                                : `rgba(${color.join(',')})`,
                              border: '1px solid #333',
                              mr: 1,
                              opacity: isGreyedOut ? 0.5 : 1,
                            }}
                          />
                          <Typography 
                            variant="body2"
                            sx={{
                              color: isGreyedOut ? 'text.disabled' : 'text.primary',
                              opacity: isGreyedOut ? 0.6 : 1,
                            }}
                          >
                            {isLoading ? (
                              <Box sx={{ display: 'flex', alignItems: 'center' }}>
                                {name} (<CustomLoadingCircle size={12} text='Loading transcripts'></CustomLoadingCircle>)
                              </Box>
                            ) : (
                              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                                <span>{`${name} (${count.toLocaleString()})`}</span>
                                {isDisplayedInHeatmap && (
                                  <Typography 
                                    sx={{ 
                                      fontStyle: 'italic', 
                                      color: 'text.secondary',
                                      fontSize: '0.75rem'
                                    }}
                                  >
                                    - Currently displayed in heatmap
                                  </Typography>
                                )}
                              </Box>
                            )}
                          </Typography>
                        </Box>
                      );
                    })}
                  </Box>

                  <Box sx={{ display: 'flex', alignItems: 'center', mt: 0 }}>
                    <Typography variant="body2" sx={{ fontWeight: 'bold' }}>
                      Total transcripts:{' '}
                      {transcriptSelection.reduce((sum, _, idx) => {
                        const positions = transcriptPositions[idx] || [];
                        const count = positions.length ? positions.length / 2 : 0;
                        return sum + count;
                      }, 0).toLocaleString()}
                    </Typography>
                  </Box>
                </Box>

                {/* Transcripts layer menus */}
                <ViewTranscriptsAsToggle 
                  setTranscriptsViewType={setTranscriptsViewType}
                  heatmapOpacity={heatmapOpacity}
                  setHeatmapOpacity={setHeatmapOpacity}
                  heatmapGridSize={heatmapGridSize}
                  setHeatmapGridSize={setHeatmapGridSize}
                  transcriptPointSize={transcriptPointSize}
                  setTranscriptPointSize={setTranscriptPointSize}
                  transcriptHeatmapCountRange={transcriptHeatmapCountRange}
                  transcriptsMenuAlignment={transcriptsMenuAlignment}
                  handleTranscriptsMenuTypeChange={handleTranscriptsMenuTypeChange}
                />
              </Box>
            )}
          </Box>
        </Box>
      )}
    {/* <DeckGL
      views={[new OrthographicView({ id: 'ortho'})]}  
      layers={layers}
      initialViewState={{
        ortho: INITIAL_VIEW_STATE  
      }}
      controller={true}
      getTooltip={getTooltip}
      style={{
        backgroundColor: deckBgColor
      }}
    /> */}
     <PictureInPictureViewer
     //@ts-ignore
       loader={loader.data}//@ts-ignore
       contrastLimits={imageChannelProps.contrastLimits}
       // Default extension is ColorPaletteExtension so no need to specify it if
      // that is the desired rendering, using the `colors` prop.
       //@ts-ignore
       colors={imageChannelProps.colors}//@ts-ignore
       channelsVisible={imageChannelProps.channelsVisible}//@ts-ignore
       selections={imageChannelProps.selections}
       height={1080}
       width={1920}
       //@ts-ignore
       otherLayers = {layers}
       deckBackgroundColor={deckBgColor}
       tissueLayerVisible={tissueLayerVisible}
       ref={deckRef}
        deckProps={{
          tileCacheSize: 32,                  // number of tiles to keep
          maxCacheByteSize: 128 * 1024 * 1024, // 128MB
          useDevicePixels: 0.1,               // downscale GPU textures
          _typedArrayManagerProps: { poolSize: 4 }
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
          backgroundColor: "rgba(38, 38, 38, 0.9)",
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