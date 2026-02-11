export interface GridDims {
    nCols: number;
    nRows: number;
    originX: number;
    originY: number;
    gridSizeX: number;
    gridSizeY: number;
    gridSizeMultiplier: number;
}

export interface TranscriptDataResult {
    counts: Record<string, Uint16Array>;
    n_transcript_count_bins: number;
}