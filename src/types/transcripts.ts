export interface GridDims {
    n_cols: number;
    n_rows: number;
    origin_x: number;
    origin_y: number;
    grid_size_x: number;
    grid_size_y: number;
    grid_size_multiplier: number;
}

export interface TranscriptDataResult {
    counts: Record<string, Uint16Array>;
    n_transcript_count_bins: number;
}