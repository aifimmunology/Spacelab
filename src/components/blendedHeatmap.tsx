import { useMemo } from 'react';
import { ContourLayer } from '@deck.gl/aggregation-layers';
import { useTranscriptsData } from './dataLoaders';
import { ROOT_URL, omeTiffScaleFactor } from '../config/constants';

// Define distinct colors for the two layers (e.g., Magenta and Green)
const PAIR_COLORS = [
    [255, 0, 255], // Magenta
    [0, 255, 0],   // Green
];

export const usePairedContourLayers = (
    visible: boolean,
    pairedTranscripts: string[], // [GeneA, GeneB]
    threshold: number = 50,       // Density threshold
    cellSize: number = 30        // Grid cell size in pixels
) => {

    // 1. Fetch data for the two selected transcripts
    const selection = useMemo(() =>
        pairedTranscripts.map(t => ({ label: t, value: 0 })),
        [pairedTranscripts]);

    const { transcriptsData, loading } = useTranscriptsData(
        ROOT_URL,
        selection,
        30, // Default Q-Score
        1000000, // Max points
        omeTiffScaleFactor
    );

    // 2. Generate the Layers
    const layers = useMemo(() => {
        // Strict early return if data isn't ready or visible
        if (!visible || !transcriptsData || pairedTranscripts.length !== 2) return [];

        return pairedTranscripts.map((transcriptName, index) => {
            const data = transcriptsData[transcriptName];

            // CRITICAL FIX: Prevent luma.gl assertion failure
            // If data is missing or empty, do NOT create the layer.
            if (!data || !data.transcriptPositions || data.transcriptPositions.length < 2) {
                return null;
            }

            const { transcriptPositions } = data;
            const pointCount = transcriptPositions.length / 2;
            const color = PAIR_COLORS[index % PAIR_COLORS.length];

            // Safety: Ensure cellSize is at least 1 to prevent 0-dimension grid errors
            const safeCellSize = 200 //Math.max(cellSize, 5);
            // Safety: Ensure threshold is at least 1
            const safeThreshold = 1 //Math.max(threshold, 1);

            return new ContourLayer({
                id: `contour-${transcriptName}`,
                data: { length: pointCount },

                // Data Accessor
                getPosition: (_: any, { index: i }: { index: number }) => {
                    const x = transcriptPositions[i * 2];
                    const y = transcriptPositions[i * 2 + 1];
                    // Safety: Catch NaNs which can crash WebGL buffers
                    if (Number.isNaN(x) || Number.isNaN(y)) return [0, 0];
                    return [x, y];
                },

                // Visuals
                cellSize: safeCellSize,
                contours: [
                    { threshold: safeThreshold, color: [...color, 100], strokeWidth: 1 },
                    { threshold: safeThreshold * 5, color: [...color, 255], strokeWidth: 2 }
                ],

                // Optimizations
                aggregation: 'SUM',
                pickable: false,
                visible: visible,

                // Update triggers
                updateTriggers: {
                    cellSize: [safeCellSize],
                    contours: [safeThreshold],
                    getPosition: [transcriptPositions]
                }
            });
        }).filter(Boolean); // Filter out nulls

    }, [visible, transcriptsData, pairedTranscripts, threshold, cellSize]);

    return { layers, loading };
};