import React, { useState, useMemo } from "react";
import { Box, Chip, IconButton, Typography} from "@mui/material";
import { Icon } from "@iconify/react";
import { DeckGL } from "@deck.gl/react";
import { ScatterplotLayer } from "@deck.gl/layers";
import { OrthographicView, OrthographicViewState } from "@deck.gl/core";

type MiniDeckProps = {
  deckBgColor?: string;
  umapScatterLayers: ScatterplotLayer[];
  umapStats?: {
    xMin: number;
    xMax: number;
    xAvg: number;
    yMin: number;
    yMax: number;
    yAvg: number;
  };

  //controlled state
  isExpanded: boolean;
  onToggleExpand: () => void;
  displayTextInfo: string | null;
  activeSidebarSection: string | null;
};


const ICON_WIDTH = 24;
const ICON_HEIGHT = 24;

export const UMAPInset: React.FC<MiniDeckProps> = ({
  deckBgColor,
  umapScatterLayers,
  umapStats,
  isExpanded,
  onToggleExpand,
  displayTextInfo,
  activeSidebarSection,
}) => {
  const [showUMAP, setShowUMAP] = useState(true);
  // const [isExpanded, setIsExpanded] = useState(false);

  // compute initial view state
  const initialViewState: OrthographicViewState = useMemo(() => {
    if (!umapStats) return { zoom: 0, target: [0, 0] };
    const xRange = umapStats.xMax - umapStats.xMin;
    const yRange = umapStats.yMax - umapStats.yMin;
    const convertedDistance = Math.max(xRange, yRange);
    const zoom = isExpanded? Math.log2(300 / convertedDistance)*1.2 : Math.log2(300 / convertedDistance);

    return {
      target: [umapStats.xAvg, umapStats.yAvg] as [number, number],
      zoom,
      minZoom: zoom - 1,
      maxZoom: zoom + 4,
    };
  }, [umapStats, isExpanded]);

  console.log(displayTextInfo)
  console.log(activeSidebarSection)


  return (
    <Box sx={{ width: "100vw", height: "100vh", position: "relative", bgcolor: "#111" }}>
      {/* Toggle button */}
      <Chip //@ts-ignore
        label={showUMAP ? `UMAP: ${activeSidebarSection? displayTextInfo[activeSidebarSection] : ''}` : "Show UMAP"}
        onClick={() => setShowUMAP(!showUMAP)}
        onDelete={showUMAP ? () => setShowUMAP(false) : undefined}
        deleteIcon={
          showUMAP ? (
            <Icon icon="material-symbols-light:close" width={ICON_WIDTH} height={ICON_HEIGHT} />
          ) : undefined
        }
        sx={{
          position: "absolute",
          top: 25,
          right: 25,
          zIndex: 2000,
          cursor: "pointer",
        }}
      />

      {/* Floating UMAP window */}
      {showUMAP && (
        <Box
          sx={{
            position: "absolute",
            top: isExpanded ? 0 : 15,
            right: isExpanded ? 0 : 15,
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
            views={new OrthographicView({ flipY: true })}
            initialViewState={initialViewState}
            controller={true}
            layers={umapScatterLayers}
          />

          {/* expand/collapse button inside the floating window */}
          <IconButton
            onClick={onToggleExpand}
            sx={{ position: "absolute", bottom: 8, left: 8 }}
          >
            <Icon
              icon={isExpanded ? "eva:collapse-fill" : "eva:expand-fill"}
              width={ICON_WIDTH}
              height={ICON_HEIGHT}
            />
          </IconButton>
        </Box>
      )}
    </Box>
  );
};
