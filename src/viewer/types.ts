export const VIEWER_ACTION_SCHEMA_VERSION = 1 as const;

export type ViewerLayerName = 'tissue' | 'cells' | 'transcripts';
export type CellsRenderAs = 'solid' | 'outline';
export type CellsResolution = 'auto' | 'low' | 'medium' | 'high';
export type TranscriptsViewType = 'points' | 'heatmap' | 'paired' | 'counts' | 'scores';

export type ViewerAction =
  | {
      type: 'dataset.select';
      datasetUuid: string;
    }
  | {
      type: 'gallery.set_filters';
      filters: Record<string, string>;
      mode?: 'replace' | 'merge';
    }
  | {
      type: 'layers.set_visibility';
      visibility: Partial<Record<ViewerLayerName, boolean>>;
    }
  | {
      type: 'image.set_channels';
      channels: string[];
    }
  | {
      type: 'image.set_channel_visibility';
      channel: string;
      visible: boolean;
    }
  | {
      type: 'image.isolate_channel';
      channel: string | null;
    }
  | {
      type: 'image.set_contrast';
      channel: string;
      range: [number, number];
    }
  | {
      type: 'image.set_gamma';
      channel: string;
      gamma: number;
    }
  | {
      type: 'image.set_viewport';
      target?: [number, number] | [number, number, number];
      zoom?: number;
    }
  | {
      type: 'cells.set_annotation';
      annotation: string | null;
    }
  | {
      type: 'cells.set_category_visibility';
      categories: string[];
      visible: boolean;
    }
  | {
      type: 'cells.set_style';
      opacity?: number;
      lineWidth?: number;
      renderAs?: CellsRenderAs;
      resolution?: CellsResolution;
    }
  | {
      type: 'transcripts.configure';
      genes?: string[];
      viewType?: TranscriptsViewType;
      focusedGene?: string | null;
      pairedGenes?: [string, string];
      weights?: Record<string, number>;
      zScore?: boolean;
      pointSize?: number;
      maxPoints?: number;
      qScore?: number;
      heatmapOpacity?: number;
      gridSize?: number;
      blendedUpperBound?: number;
      calculateScore?: boolean;
    }
  | {
      type: 'transcripts.calculate_score';
    };

/** Wire shape consumed after a `viewer.action.proposed` chat event is confirmed. */
export interface ViewerActionEnvelope {
  actionId: string;
  datasetUuid: string | null;
  baseRevision: number;
  reason: string;
  requiresConfirmation: boolean;
  action: ViewerAction;
}

export interface ViewerActionError {
  code: string;
  message: string;
  details?: Readonly<Record<string, unknown>>;
}

export type ViewerActionStatus =
  | 'applied'
  | 'noop'
  | 'rejected'
  | 'stale'
  | 'failed'
  | 'confirmation_required'
  | 'busy';

export interface ViewerActionResult {
  actionId: string;
  status: ViewerActionStatus;
  previousRevision: number;
  revision: number;
  undoAvailable: boolean;
  error?: ViewerActionError;
}

export interface ViewerUndoResult {
  status: 'applied' | 'unavailable' | 'stale' | 'failed' | 'busy';
  previousRevision: number;
  revision: number;
  undoAvailable: boolean;
  actionId?: string;
  error?: ViewerActionError;
}

export interface ImageChannelSnapshot {
  number: number;
  name: string;
  active: boolean;
  visible: boolean;
  isolated: boolean;
  contrast: readonly [number, number];
  contrastBounds: readonly [number, number];
  gamma: number;
}

export interface ImageViewerSnapshot {
  ready: boolean;
  channelCount: number;
  channels: readonly ImageChannelSnapshot[];
  channelsTruncated: boolean;
  maxActiveChannels: number;
  viewport: {
    target?: readonly number[];
    zoom?: number | readonly number[];
  } | null;
}

export interface CellsViewerSnapshot {
  ready: boolean;
  annotation: string | null;
  annotationType: 'categorical' | 'continuous';
  availableAnnotationCount: number;
  availableAnnotations: readonly string[];
  annotationsTruncated: boolean;
  categoryCount: number;
  categories: readonly { name: string; visible: boolean }[];
  categoriesTruncated: boolean;
  opacity: number;
  lineWidth: number;
  renderAs: CellsRenderAs;
  resolution: CellsResolution;
  cellCount: number;
  loading: boolean;
}

export interface TranscriptsViewerSnapshot {
  available: boolean;
  geneCount: number;
  selectedGeneCount: number;
  selectedGenes: readonly string[];
  selectedGenesTruncated: boolean;
  viewType: TranscriptsViewType;
  focusedGene: string | null;
  pairedGenes: readonly string[];
  weights: Readonly<Record<string, number>>;
  zScore: boolean;
  pointSize: number;
  maxPoints: number;
  qScore: number;
  heatmapOpacity: number;
  gridSize: number;
  blendedUpperBound: number;
  loading: boolean;
  scoreStatus: 'idle' | 'calculating' | 'ready';
}

export interface GalleryViewerSnapshot {
  status: 'loading' | 'ready' | 'failed';
  datasetCount: number;
  visibleDatasetCount: number;
  datasets: readonly { uuid: string; label: string }[];
  datasetsTruncated: boolean;
  activeFilters: Readonly<Record<string, string>>;
  filterOptions: Readonly<Record<string, readonly string[]>>;
  filterOptionsTruncated: boolean;
}

export interface LayersViewerSnapshot {
  visibility: Readonly<Record<ViewerLayerName, boolean>>;
}

export interface ViewerSnapshot {
  schemaVersion: typeof VIEWER_ACTION_SCHEMA_VERSION;
  revision: number;
  datasetUuid: string | null;
  screen: 'gallery' | 'dataset';
  gallery?: GalleryViewerSnapshot;
  layers?: LayersViewerSnapshot;
  image?: ImageViewerSnapshot;
  cells?: CellsViewerSnapshot;
  transcripts?: TranscriptsViewerSnapshot;
}

export type CapabilityKind =
  | 'datasets'
  | 'image_channels'
  | 'cell_annotations'
  | 'cell_categories'
  | 'genes';

export interface CapabilityQuery {
  kind: CapabilityKind;
  query?: string;
  limit?: number;
}

export interface CapabilitySearchResult {
  kind: CapabilityKind;
  total: number;
  matches: readonly string[];
  truncated: boolean;
}

export interface ViewerApplyOutcome {
  /** False is reserved for a validated command that already matches live state. */
  changed: boolean;
  undo?: () => void | Promise<void>;
}

export type ViewerBindingSlice =
  | 'dataset'
  | 'gallery'
  | 'layers'
  | 'image'
  | 'cells'
  | 'transcripts';

export interface ViewerSliceAdapter<S> {
  snapshot: S;
  /** Small deterministic value; never include typed arrays or full point/cell data. */
  revisionKey: string;
  accepts(action: ViewerAction): boolean;
  wouldChange(action: ViewerAction): boolean;
  apply(action: ViewerAction): ViewerApplyOutcome | Promise<ViewerApplyOutcome>;
  /** State slices intentionally committed by one action, for async race accounting. */
  affectedSlices?(action: ViewerAction): readonly ViewerBindingSlice[];
  searchCapabilities?(query: CapabilityQuery): CapabilitySearchResult | null;
}

export interface ViewerAdapterBindings {
  datasetUuid: string | null;
  gallery?: ViewerSliceAdapter<GalleryViewerSnapshot>;
  layers?: ViewerSliceAdapter<LayersViewerSnapshot>;
  image?: ViewerSliceAdapter<ImageViewerSnapshot>;
  cells?: ViewerSliceAdapter<CellsViewerSnapshot>;
  transcripts?: ViewerSliceAdapter<TranscriptsViewerSnapshot>;
}

export interface ViewerAdapter {
  snapshot: ViewerSnapshot;
  /** Read the controller's latest post-commit bindings without forcing a second React render. */
  getSnapshot(): ViewerSnapshot;
  canUndo: boolean;
  dispatch(
    envelope: ViewerActionEnvelope,
    options?: { confirmed?: boolean },
  ): Promise<ViewerActionResult>;
  undo(expectedRevision?: number, expectedActionId?: string): Promise<ViewerUndoResult>;
  searchCapabilities(query: CapabilityQuery): CapabilitySearchResult;
}
