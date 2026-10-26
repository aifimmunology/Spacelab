import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { OrthographicView } from '@deck.gl/core';
import { ScatterplotLayer } from '@deck.gl/layers';
import DeckGL from '@deck.gl/react';
import { Typography, useMediaQuery } from '@mui/material';
import { useTheme } from '@mui/material/styles';

import { HEADER_HEIGHT } from '../config/constants';
import { getPolygonTooltip, removeDeckTooltip } from '../utils/tooltips';
import type { UmapStatus } from './umapData';

export type UmapSide = 'left' | 'right';

export const UMAP_PANE_WIDTH = '40vw';
export const UMAP_PANE_HEIGHT = '40vh';

// Matches the sidebar's xs breakpoint.
export const useIsMobile = () => useMediaQuery('(max-width:599.95px)');

// Phones stack the UMAP above/below the tissue instead of beside it ('left' is
// then the top pane, 'right' the bottom one).
export const useUmapStacked = useIsMobile;

// Where the tissue canvas sits once a UMAP pane takes its share of the window.
export const tissueFrame = (side: UmapSide | null, stacked: boolean) => ({
  left: !stacked && side === 'left' ? UMAP_PANE_WIDTH : '0px',
  top: stacked && side === 'left' ? UMAP_PANE_HEIGHT : '0px',
  width: !stacked && side ? `calc(100% - ${UMAP_PANE_WIDTH})` : '100%',
  height: stacked && side ? `calc(100% - ${UMAP_PANE_HEIGHT})` : '100%',
});

const VIEW = new OrthographicView({ id: 'umap', controller: true });
const FIT_PADDING = 0.9;
export const DEFAULT_UMAP_POINT_SIZE = 1.5;

interface UmapPaneProps {
  side: UmapSide;
  // Interleaved [x0, y0, x1, y1, ...] UMAP positions, one pair per cell.
  coordinates: Float32Array | null;
  status: UmapStatus;
  // Packed RGBA per point (obs order); null draws every point in one gray.
  colors?: Uint8Array | null;
  // Hover text for a point (cell) index; null shows no tooltip.
  getTooltip?: (index: number) => string | null;
  // Name of what colors the points (gene or annotation); null when uncolored.
  colorLabel?: string | null;
  // Point radius in screen pixels.
  pointSize?: number;
}

const boundsOf = (xy: Float32Array) => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < xy.length; i += 2) {
    const x = xy[i];
    const y = xy[i + 1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
};

// Second DeckGL canvas shown beside the tissue view: one point per cell at its
// UMAP position.
const UmapPane: React.FC<UmapPaneProps> = ({
  side,
  coordinates,
  status,
  colors = null,
  getTooltip,
  colorLabel = null,
  pointSize = DEFAULT_UMAP_POINT_SIZE,
}) => {
  const theme = useTheme();
  const stacked = useUmapStacked();
  const canvasBoxRef = useRef<HTMLDivElement>(null);
  const [viewState, setViewState] = useState<any>({ target: [0, 0, 0], zoom: 0 });

  // The tooltip div lives on <body>; don't leave it behind when the pane closes.
  useEffect(() => removeDeckTooltip, []);

  // Refit once per loaded embedding; panning and zooming afterwards is the user's.
  useEffect(() => {
    const box = canvasBoxRef.current;
    if (!coordinates || !box) return;
    const b = boundsOf(coordinates);
    if (!b) return;
    const spanX = Math.max(b.maxX - b.minX, 1e-6);
    const spanY = Math.max(b.maxY - b.minY, 1e-6);
    const zoom = Math.log2(
      Math.min((box.clientWidth * FIT_PADDING) / spanX, (box.clientHeight * FIT_PADDING) / spanY),
    );
    setViewState({
      target: [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, 0],
      zoom: Number.isFinite(zoom) ? zoom : 0,
    });
  }, [coordinates]);

  // Binary attribute path: deck.gl reads positions straight from the typed array
  // instead of calling an accessor per cell (~1M cells).
  // Colors from before a tissue switch don't match the new embedding's length.
  const pointColors =
    colors && coordinates && colors.length === coordinates.length * 2 ? colors : null;
  const layers = useMemo(
    () =>
      coordinates
        ? [
            new ScatterplotLayer({
              id: 'umap-points',
              data: {
                length: coordinates.length / 2,
                attributes: {
                  getPosition: { value: coordinates, size: 2 },
                  ...(pointColors ? { getFillColor: { value: pointColors, size: 4 } } : {}),
                },
              },
              ...(pointColors ? {} : { getFillColor: [120, 120, 120, 200] }),
              pickable: true,
              onHover: (info: any) => {
                const text = info.index >= 0 ? getTooltip?.(info.index) : null;
                getPolygonTooltip({ ...info, picked: text != null }, text ?? undefined);
              },
              radiusUnits: 'pixels',
              getRadius: pointSize,
            }),
          ]
        : [],
    [coordinates, pointColors, pointSize, getTooltip],
  );

  return (
    <div
      style={{
        position: 'relative',
        flex: `0 0 ${stacked ? UMAP_PANE_HEIGHT : UMAP_PANE_WIDTH}`,
        // The left icon rail overlays the page's left edge.
        paddingLeft: !stacked && side === 'left' ? HEADER_HEIGHT : 0,
        boxSizing: 'border-box',
        background: theme.palette.background.paper,
        [stacked
          ? side === 'left'
            ? 'borderBottom'
            : 'borderTop'
          : side === 'left'
            ? 'borderRight'
            : 'borderLeft']: `1px solid ${theme.palette.divider}`,
      }}
    >
      <div ref={canvasBoxRef} style={{ position: 'relative', width: '100%', height: '100%' }}>
        <DeckGL
          views={VIEW}
          viewState={viewState}
          onViewStateChange={({ viewState: vs }: { viewState: any }) => setViewState(vs)}
          controller
          layers={layers}
        />
        <div
          style={{
            position: 'absolute',
            top: 12,
            left: 16,
            pointerEvents: 'none',
            display: 'flex',
            alignItems: 'baseline',
            gap: 8,
          }}
        >
          <Typography
            variant="caption"
            sx={{ fontWeight: 600, letterSpacing: '0.08em', color: 'text.primary' }}
          >
            UMAP
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {colorLabel ? `Colored by ${colorLabel}` : 'Uncolored'}
          </Typography>
        </div>
        {(status === 'loading' || status === 'error') && (
          <Typography
            variant="body2"
            color="text.secondary"
            sx={{ position: 'absolute', top: 40, left: 16, pointerEvents: 'none' }}
          >
            {status === 'loading' ? 'Loading UMAP…' : 'UMAP is not available for this data set'}
          </Typography>
        )}
      </div>
    </div>
  );
};

export default UmapPane;
