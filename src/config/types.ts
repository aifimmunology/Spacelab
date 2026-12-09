import type { COLOR_OPTIONS } from './constants';
import type { Affine2D } from '../utils/affine';

// general app
export interface AppProps {
  polygonData?: number[][];
  autoHighlight?: boolean;
  onTilesLoad?: () => void;
}

export type ColorOption = keyof typeof COLOR_OPTIONS;

export type ActiveSelectionType =
  | 'dataset-info'
  | 'tissue'
  | 'cells'
  | 'transcripts'
  | 'lasso'
  | 'gradient'
  | 'presets'
  | 'umap'
  | null;

// tissue-set manifest
// Which on-disk layout a tissue's `<uuid>-spatial-viz.zarr` uses, and so which
// loader module reads it: 'allenSpatialData' is the app's own prep-script
// format (components/dataLoaders.ts), 'spatialData' is a scverse SpatialData
// store read as-is (components/spatialDataLoaders.ts). Absent means allen.
export type DataSourceType = 'spatialData' | 'allenSpatialData';

// SpatialData element names to read, for stores holding more than one of a
// kind (e.g. cell_boundaries + nucleus_boundaries). Each is optional; an unset
// kind falls back to the store's first element of that kind in sorted order.
export interface SpatialDataElementNames {
  image?: string;
  shapes?: string;
  points?: string;
  table?: string;
}

// What each layer hook needs to pick and drive its loader module.
export interface DataSource {
  type: DataSourceType;
  elements?: SpatialDataElementNames;
}

// A zarr group in the allen format's cells/ or transcripts/ layout — which the
// SpatialData sidecars (shapes.zarr, points.zarr) share — and how its
// coordinates map to world space. One reader serves both formats.
export interface ZarrGroupSource {
  url: string;
  toWorld: Affine2D;
}

// An alternative cell segmentation listed under a tissue's manifest
// "segmentations" key. `path` is relative to cells/uns/ (allen) or the cells'
// shapes element (SpatialData): a zarr group holding a flat polygon_vertices
// array with a polygon_offset attr (scripts/geojson_to_flat_zarr.py writes one).
export interface SegmentationOption {
  label: string;
  path: string;
}

// Shape of the tissue-set manifest, keyed by dataset UUID.
// A filterable metadata value may be a single value or a list of values
// (e.g. a tissue with multiple disease states); a list becomes several chips.
export interface TissueEntry {
  // Primary card heading; generalized from the old `tissueID` so it can be
  // customized to any label (tissue ID, sample name, condition, etc.).
  majorLabel: string;
  // Legacy key — still honored as a fallback for older manifests.
  tissueID?: string;
  description: string;
  nCells?: string;
  filterableMetadata?: Record<string, string | string[]>;
  // Optional free-form label/value rows shown in the Data info tab.
  sampleInfo?: { label: string; value: string }[];
  // Optional per-channel contrast overrides for the tissue image, matched to
  // the OME-Zarr omero channels by label (see useOMEZarrConfig).
  channels?: {
    label: string;
    window?: { min?: number; max?: number; start?: number; end?: number };
  }[];
  dataSourceType?: DataSourceType;
  spatialDataElements?: SpatialDataElementNames;
  // Named gene lists shown as toggleable groups in the Transcripts menu; see utils/geneGroups.ts.
  geneGroups?: Record<string, string[]>;
  // Named sets of image channel labels the Add marker picker offers as one option (a brightfield
  // or H&E set, say); see utils/channelGroups.ts.
  channelGroups?: Record<string, string[]>;
  // Cell-type hierarchy for the legend grouping; see utils/cellTypeHierarchy.ts.
  cellTypeHierarchy?: {
    levels: string[];
    children: Record<string, Record<string, string[]>>;
  };
}

export interface TissueSet {
  [uuid: string]: TissueEntry;
}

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
  name: string;
  number_genes: number;
  number_rnas: number;
  spatial_units: string;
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
  colorFromManifest?: boolean; // the manifest set `color`, so it is never reassigned on add
  active?: boolean; // omero "active" flag — seeds the default displayed marker set
}

export interface TiffConfig {
  physical_size_x: number;
  channels: Channel[];
  contrastFromManifest: boolean;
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

export type SetChannelState = React.Dispatch<React.SetStateAction<ChannelStateType>>;

// for DZI
export type TilelayerDimensions = {
  width: number;
  height: number;
  tileSize: number;
};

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
  index: number;
  layer: {
    id: string;
  };
  [key: string]: any;
};

export type binaryPolygonDataType = {
  [key: string]: {
    positions: Float32Array;
    startIndices: Uint32Array;
    // Original cell index of each polygon in this buffer. Polygon index no
    // longer equals cell index once the view-window cull drops cells, so
    // per-cell coloring/tooltips must go through this mapping.
    cellIndices: Uint32Array;
    length: number;
    // Triangle vertex indices, present when built for a filled layer.
    indices?: Uint32Array;
    // Built for "view as points": positions holds one center per cell.
    points?: boolean;
  };
};

export type CellAnnotationsColorMapType = {
  [key: string]: [number, number, number];
};

// One obs column as the loader modules hand it to the cells layer, whatever
// the on-disk encoding. codes index categories, one entry per cell; numeric
// values keep the stored precision (category labels are built from them).
export type CellAnnotationColumn =
  | { kind: 'categorical'; categories: string[]; codes: ArrayLike<number> }
  | { kind: 'numeric'; values: ArrayLike<number> };

// The cell-type hierarchy as the legend grouping reads it: `keys` maps each value of
// the first level to the cell types it holds in every finer level.
export interface CelltypeHierarchy {
  celltype_hierarchy_levels: string[];
  keys: Record<string, Record<string, string[]>>;
}

export interface CellAnnotationOptions {
  options: string[]; // obs columns offered in the annotation dropdown, in order
}

export type CellsDataStateType = {
  cellAnnotationsSelection: { label: string; value: string } | null; // the annotation from the cell annotaitons dropdown
  cellAnnotationsCodes: Record<number, number[]>; // unique cell type codes as keys and indices of those cells as values
  cellAnnotationsCats: string[]; // unique cell label strings to decode codes
  annotationType?: 'categorical' | 'continuous'; // categorical (codes/categories) vs continuous (numeric array)
  continuousValues?: Float32Array | null; // per-cell numeric values (cell-indexed) for continuous annotations
  continuousRange?: [number, number] | null; // [min, max] of continuous values, ignoring NaN
};

// The cells layer's secondary annotation: a categorical column whose categories are
// counted within each primary-annotation group. It never colors the polygons.
export type SecondaryAnnotationState = {
  selection: { label: string; value: string } | null;
  cats: string[]; // secondary category labels, by code
  // "<primary column>|<secondary column>" the counts were computed for; null until they are.
  crossKey: string | null;
  // Cells per (primary code, secondary code), flat row-major: [p * cats.length + s].
  counts: Uint32Array | null;
};

export type polygonResolutionOptionsType = {
  low: [number, number];
  medium: [number, number];
  high: [number, number];
};

export type PolygonResolutionLevelType = keyof polygonResolutionOptionsType;

// What the user picked in the cells settings: a pinned level, or "auto" (the
// default) which derives the level from the current zoom.
export type PolygonResolutionModeType = 'auto' | PolygonResolutionLevelType;

// World-space view rect as [minX, minY, maxX, maxY].
export type WorldBounds = [number, number, number, number];

// The geometry parameters actually handed to the polygon worker: the resolution
// level in force, and the view rect to cull to (null = every cell).
export type PolygonCullStateType = {
  level: PolygonResolutionLevelType;
  bounds: WorldBounds | null;
};

// transcripts layer
export type TranscriptsDropdownSelectionType = {
  label: string;
  value: number;
}[];

export interface TranscriptInfo {
  transcriptPositions: Float32Array;
  transcriptQScores: Float32Array | Float64Array | Uint8Array;
  transcriptIndex: number;
  nTotalTranscripts: number;
  nDownsampledTranscripts: number;
  isDownsampled: boolean;
}

export type TranscriptsData = {
  [transcriptName: string]: TranscriptInfo;
};
