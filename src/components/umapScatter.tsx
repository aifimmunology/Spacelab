import React, { useState, useMemo } from "react";
import { Box, Chip } from "@mui/material";
import { Icon } from "@iconify/react";
import { DeckGL } from "@deck.gl/react";
import { ScatterplotLayer } from "@deck.gl/layers";
import { OrthographicView, OrthographicViewState } from "@deck.gl/core";

type MiniDeckProps = {
  deckBgColor?: string;
  umapCoords?: Float32Array;
  umapStats?: {
    xMin: number;
    xMax: number;
    xAvg: number;
    yMin: number;
    yMax: number;
    yAvg: number;
  };
};

const ICON_WIDTH = 24;
const ICON_HEIGHT = 24;

export const UMAPInset: React.FC<MiniDeckProps> = ({
  deckBgColor,
  umapCoords,
  umapStats,
}) => {
  const [showUMAP, setShowUMAP] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);

  const toggleExpand = () => setIsExpanded((prev) => !prev);

  // Compute initial view state
  const initialViewState: OrthographicViewState = useMemo(() => {
    if (!umapStats) return { zoom: 0, target: [0, 0] };
    const xRange = umapStats.xMax - umapStats.xMin;
    const yRange = umapStats.yMax - umapStats.yMin;
    const convertedDistance = Math.max(xRange, yRange);
    const zoom = Math.log2(300 / convertedDistance);

    return {
      target: [umapStats.xAvg, umapStats.yAvg] as [number, number],
      zoom,
      minZoom: zoom - 1,
      maxZoom: zoom + 4,
    };
  }, [umapStats]);

  // Scatterplot layer
  const layers = useMemo(() => {
    if (!umapCoords) return [];
    const length = umapCoords.length / 2;

    return [
      new ScatterplotLayer({
        id: "umap-scatter-layer",
        data: { length },
        getPosition: (d, { index }) => [
          umapCoords[index * 2],
          umapCoords[index * 2 + 1],
        ],
        getFillColor: [0, 128, 255],
        filled: true,
        radiusScale: 0.05,
        radiusMinPixels: 0.25,
        getRadius: 0.25,
        lineWidthMinPixels: 1,
        pickable: false,
      }),
    ];
  }, [umapCoords]);

  return (
    <Box sx={{ width: "100vw", height: "100vh", position: "relative", bgcolor: "#111" }}>
      {/* Toggle button */}
      <Chip
        label={showUMAP ? "UMAP" : "Show UMAP"}
        onClick={() => setShowUMAP(!showUMAP)}
        onDelete={showUMAP ? () => setShowUMAP(false) : undefined}
        deleteIcon={
          showUMAP ? (
            <Icon icon="material-symbols-light:close" width={ICON_WIDTH} height={ICON_HEIGHT} />
          ) : undefined
        }
        sx={{
          position: "absolute",
          top: 27,
          right: 27,
          zIndex: 2000,
          cursor: "pointer",
        }}
      />

      {/* Floating UMAP window */}
      {showUMAP && (
        <Box
          sx={{
            position: "absolute",
            top: isExpanded ? 0 : 20,
            right: isExpanded ? 0 : 20,
            width: isExpanded ? "50vw" : 400,
            height: isExpanded ? "93vh" : 400,
            border: "1px solid gray",
            borderRadius: 1,
            overflow: "hidden",
            zIndex: 1500,
            backgroundColor: deckBgColor,
            transition: "all 0.3s ease-in-out",
          }}
        >
          {/* DeckGL */}
          <DeckGL
            views={new OrthographicView({ flipY: false })}
            initialViewState={initialViewState}
            controller={true}
            layers={layers}
          />

          {/* expand/collapse button inside the floating window */}
          <Icon
            icon={isExpanded ? "eva:collapse-fill" : "eva:expand-fill"}
            width={ICON_WIDTH}
            height={ICON_HEIGHT}
            onClick={toggleExpand}
            style={{
              position: "absolute",
              bottom: 8,
              left: 8,
              zIndex: 3000,
              cursor: "pointer",
            }}
          />
        </Box>
      )}
    </Box>
  );
};
