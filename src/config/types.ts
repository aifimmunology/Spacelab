import { COLOR_OPTIONS } from "./constants";


export interface AppProps {
  polygonData?: number[][];
  autoHighlight?: boolean;
  onTilesLoad?: () => void;
}

export type TranscriptsDropdownSelectionType = {
  label: string;
  value: number;
}[];



export type ColorOption = keyof typeof COLOR_OPTIONS;

export interface TilelayerDimensions {
  width: number;
  height: number;
  tileSize: number;
}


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

export interface CellAnnotationsColorMap {
  [key: string]: number[]; 
}


export interface CellsDataStateType {
  cellAnnotationsSelection: string, // the annotation from the cell annotaitons dropdown  
  cellAnnotationsCodes: Record<number, number[]>, // unique cell type codes as keys and indices of those cells as values
  cellAnnotationsCats: string[], // unique cell label strings to decode codes
}




// transcript info type that is retured by useTranscriptPositions below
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