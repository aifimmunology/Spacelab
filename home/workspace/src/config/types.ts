import { COLOR_OPTIONS } from "./constants";


// general app
export interface AppProps {
  polygonData?: number[][];
  autoHighlight?: boolean;
  onTilesLoad?: () => void;
}

export type ColorOption = keyof typeof COLOR_OPTIONS;

export type ActiveSelectionType = 'dataset-info' | 'tissue' | 'cells' | 'transcripts' | null;


// data info layer
export interface DataSetInfo {
  major_version: number;
  minor_version: number;
  name?: string;
  number_cells: number;
  polygon_set_descriptions?: string[];
  polygon_set_display_names?: string[];
  polygon_set_names?: string[];
  segmentation_methods?: string[];
  spatial_units: string;
}

export interface DataSetTranscriptsInfo {
  major_version: number;
  minor_version: number;
  name: String;
  number_genes: number;
  number_rnas: number;
  spatial_units: string;
}


export interface DatasetConfig {
  app_title?: string;
  study_overview?: string; // URL string
  authors?: { name: string; link: string }[];
  citation?: string;
  citation_link?: string; // URL string
  description?: string;
  additional_links?: { label: string; url: string }[];
  contact_email?: string;
  [key: string]: any;
}


// image layer
export interface Contrast {
  min: number;
  max: number;
  defaultLower: number;
  defaultUpper: number;
}

export interface Channel {
  channel_number: number;
  channel_name: string;
  color: number[];
  contrast: Contrast;
}

export interface TiffConfig {
  physical_size_x: number;
  channels: Channel[];
}

// yes yes, needs work :( 
export type OmeTiffDataType = {
  data: any;
  metadata: any;
} | null;

type RGB = [number, number, number];
type ContrastLimits = [number, number];

type ChannelSelection = {
  z: number;
  t: number;
  c: number;
};


export type ChannelStateType = {
  selections: ChannelSelection[];
  colors: RGB[];
  contrastLimits: ContrastLimits[];
  channelsVisible: boolean[];
} | null;

export type SetChannelState = React.Dispatch<
  React.SetStateAction<ChannelStateType>
>;

// for DZI
export type TilelayerDimensions = {
  width: number;
  height: number;
  tileSize: number;
}

export interface ImageChannelSelections {
  selections: Array<{
    z: number;
    t: number;
    c: number;
  }>;
  colors: [number, number, number][];
  contrastLimits: [number, number][];
  channelsVisible: boolean[];
}


// cells layer
export type CellAnnotationOptionType = {
  label: string;
  value: string;
};

export type PolygonPickingInfo = {
  x: number;
  y: number;
  layer: {
    id: string;
  };
  [key: string]: any;
};

export type binaryPolygonDataType = {
  [key: string]: {
    positions: Float32Array;
    startIndices: Uint32Array;
    length: number;
  }
}

export type CellAnnotationsColorMapType = {
  [key: string]: [number, number, number];
}

export type CellsDataStateType = {
  cellAnnotationsSelection: { label: string, value: string } | null, // the annotation from the cell annotaitons dropdown
  cellAnnotationsCodes: Record<number, number[]>, // unique cell type codes as keys and indices of those cells as values
  cellAnnotationsCats: string[], // unique cell label strings to decode codes
  annotationType?: 'categorical' | 'continuous', // categorical (codes/categories) vs continuous (numeric array)
  continuousValues?: Float32Array | null, // per-cell numeric values (cell-indexed) for continuous annotations
  continuousRange?: [number, number] | null, // [min, max] of continuous values, ignoring NaN
}

export type polygonResolutionOptionsType = {
  low: [number, number],
  medium: [number, number],
  high: [number, number],
}

export type PolygonResolutionLevelType = keyof polygonResolutionOptionsType;


// transcripts layer
export type TranscriptsDropdownSelectionType = {
  label: string;
  value: number;
}[];

export interface TranscriptInfo {
  transcriptPositions: Float32Array;
  transcriptQScores: (Float32Array | Float64Array | Uint8Array);
  transcriptIndex: number;
  nTotalTranscripts: number;
  nDownsampledTranscripts: number;
  isDownsampled: boolean;
}

export type TranscriptsData = {
  [transcriptName: string]: TranscriptInfo;
};


