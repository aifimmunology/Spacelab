import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { OrthographicView } from '@deck.gl/core';
import { ScatterplotLayer } from '@deck.gl/layers';
import { Icon } from '@iconify/react';
import DeckGL from '@deck.gl/react';
import { Box, Typography, useMediaQuery } from '@mui/material';
import { useTheme } from '@mui/material/styles';

import { HEADER_HEIGHT, SCROLL_ZOOM_SPEED, VIEWER_BACKGROUND } from '../config/constants';
import { formatContinuousValue, VIRIDIS_STOPS } from '../utils/functions';
import type { Opaque } from '../utils/opaque';
import { getPolygonTooltip, removeDeckTooltip } from '../utils/tooltips';
import { LoadingPill } from '../ui/Loading';
import { EASE_OUT, enter, popIn, slideInLeft, slideInRight } from '../ui/motion';
import { revealProps, useRevealLayers } from './revealLayers';
import type { UmapStatus } from './umapData';

export interface UmapColorOption {
  key: string;
  group: 'cells' | 'genes';
  label: string;
  active: boolean;
  onSelect: () => void;
  // A gene's transcript color.
  color?: [number, number, number];
}

export type UmapSide = 'left' | 'right';

// The UMAP recolors often (every color-by click, every lasso), so its recolor
// pop-in is quicker and softer: points barely fade and barely shrink.
const UMAP_REVEAL = { duration: 500, recolorAlpha: 0.7, recolorScale: 0.9 };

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

// Low values at the bottom, matching the colors the UMAP worker paints.
const VIRIDIS_GRADIENT = `linear-gradient(to top, ${VIRIDIS_STOPS.map(
  ([r, g, b], i) => `rgb(${r}, ${g}, ${b}) ${(i / (VIRIDIS_STOPS.length - 1)) * 100}%`,
).join(', ')})`;

const CONTROLLER = { scrollZoom: { speed: SCROLL_ZOOM_SPEED } };
const VIEW = new OrthographicView({ id: 'umap', controller: CONTROLLER });
const FIT_PADDING = 0.9;
export const MIN_UMAP_POINT_SIZE = 0.1;
export const DEFAULT_UMAP_POINT_SIZE = 1.5;

// Linear fit: denser embeddings need smaller points to stay legible. The line
// reaches zero near 830k points, so it is floored at the slider's minimum.
export const defaultUmapPointSize = (nPoints: number) =>
  nPoints > 0
    ? Math.max(MIN_UMAP_POINT_SIZE, Math.round((-7.34e-7 * nPoints + 0.612) * 100) / 100)
    : DEFAULT_UMAP_POINT_SIZE;
// RGBA bytes packed little-endian so one Uint32Array.fill paints every point.
const packRgba = (rgba: number[]) => new Uint32Array(new Uint8Array(rgba).buffer)[0];
// Unselected points recede into the background: dark grey in dark mode, light in light mode.
const UNSELECTED_PACKED = {
  dark: packRgba([50, 50, 50, 200]),
  light: packRgba([215, 215, 215, 200]),
};
const SELECTED_SIZE_SCALE = 3.5;
const SELECTED_DEFAULT_RGBA = [120, 120, 120, 255];

interface UmapPaneProps {
  side: UmapSide;
  // False in the clean view, where the left icon rail is hidden and needs no padding.
  railVisible?: boolean;
  // Interleaved [x0, y0, x1, y1, ...] UMAP positions, one pair per cell.
  coordinates: Opaque<Float32Array | null>;
  status: UmapStatus;
  // Packed RGBA per point (obs order); null draws every point in one gray.
  colors?: Opaque<Uint8Array | null>;
  // Hover text for a point (cell) index; null shows no tooltip.
  getTooltip?: (index: number) => string | null;
  // Point radius in screen pixels.
  pointSize?: number;
  // Cell indices (lasso selection) that keep their colors; all others turn gray.
  highlightIndices?: Opaque<Uint32Array | null>;
  // What the points are colored by (annotation or gene), shown after the title.
  colorLabel?: string;
  // [min, max] of the gene coloring the points; draws a viridis legend when set.
  expressionRange?: [number, number] | null;
  // What the points are waiting on once the embedding is loaded (a gene's
  // expression, the worker's recolor); null when nothing is.
  loadingText?: string | null;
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
  railVisible = true,
  coordinates: coordinatesBox,
  status,
  colors: colorsBox,
  getTooltip,
  pointSize = DEFAULT_UMAP_POINT_SIZE,
  highlightIndices: highlightBox,
  colorLabel,
  expressionRange = null,
  loadingText = null,
}) => {
  const coordinates = coordinatesBox.value;
  const colors = colorsBox?.value ?? null;
  const highlightIndices = highlightBox?.value ?? null;
  const theme = useTheme();
  const stacked = useUmapStacked();
  const canvasBoxRef = useRef<HTMLDivElement>(null);
  const [viewState, setViewState] = useState<any>({ target: [0, 0, 0], zoom: 0 });
  const fitZoomRef = useRef(0);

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
    fitZoomRef.current = Number.isFinite(zoom) ? zoom : 0;
    setViewState({
      target: [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, 0],
      zoom: fitZoomRef.current,
    });
  }, [coordinates]);

  // Binary attribute path: deck.gl reads positions straight from the typed array
  // instead of calling an accessor per cell (~1M cells).
  // Colors from before a tissue switch don't match the new embedding's length.
  const pointColors =
    colors && coordinates && colors.length === coordinates.length * 2 ? colors : null;
  // With a lasso selection, unselected points go gray and selected ones keep their
  // own color; selected ones are drawn at twice the radius.
  const selectionActive = !!coordinates && !!highlightIndices && highlightIndices.length > 0;
  const displayColors = useMemo(() => {
    if (!selectionActive || !coordinates || !highlightIndices) return pointColors;
    const n = coordinates.length / 2;
    const out = new Uint8Array(n * 4);
    new Uint32Array(out.buffer).fill(UNSELECTED_PACKED[theme.palette.mode]);
    for (let i = 0; i < highlightIndices.length; i++) {
      const c = highlightIndices[i];
      if (c >= n) continue;
      if (pointColors) out.set(pointColors.subarray(c * 4, c * 4 + 4), c * 4);
      else out.set(SELECTED_DEFAULT_RGBA, c * 4);
    }
    return out;
  }, [selectionActive, coordinates, highlightIndices, pointColors, theme.palette.mode]);
  // Per-point radius multiplier; the pixel size itself is `radiusScale`, so dragging
  // the point-size slider doesn't rebuild any per-point buffer.
  const radiusMultipliers = useMemo(() => {
    if (!selectionActive || !coordinates || !highlightIndices) return null;
    const n = coordinates.length / 2;
    const out = new Float32Array(n).fill(1);
    for (let i = 0; i < highlightIndices.length; i++) {
      if (highlightIndices[i] < n) out[highlightIndices[i]] = SELECTED_SIZE_SCALE;
    }
    return out;
  }, [selectionActive, coordinates, highlightIndices]);
  // Points hold the slider's pixel size at and below the fitted view and grow as the
  // user zooms in (half a doubling per zoom level) so they stay visible up close.
  const zoomScale = 2 ** (0.5 * Math.max(0, (viewState.zoom ?? 0) - fitZoomRef.current));
  // Kept apart from the layer so zooming (radiusScale only) never swaps the data
  // identity, which would re-upload the position, color, and radius buffers.
  const data = useMemo(
    () =>
      coordinates && {
        length: coordinates.length / 2,
        attributes: {
          getPosition: { value: coordinates, size: 2 },
          ...(radiusMultipliers ? { getRadius: { value: radiusMultipliers, size: 1 } } : {}),
          ...(displayColors ? { getFillColor: { value: displayColors, size: 4 } } : {}),
        },
      },
    [coordinates, radiusMultipliers, displayColors],
  );
  const layers = useMemo(
    () =>
      data
        ? [
            new ScatterplotLayer({
              id: 'umap-points',
              data,
              ...revealProps({ signature: displayColors }),
              ...(displayColors ? {} : { getFillColor: [120, 120, 120, 200] }),
              pickable: true,
              onHover: (info: any) => {
                const text = info.index >= 0 ? getTooltip?.(info.index) : null;
                getPolygonTooltip({ ...info, picked: text != null }, text ?? undefined);
              },
              radiusUnits: 'pixels',
              ...(radiusMultipliers ? {} : { getRadius: 1 }),
              radiusScale: pointSize * zoomScale,
            }),
          ]
        : [],
    [data, displayColors, radiusMultipliers, pointSize, zoomScale, getTooltip],
  );
  const revealedLayers = useRevealLayers(layers, UMAP_REVEAL);

  return (
    <Box
      sx={enter(side === 'left' ? slideInLeft : slideInRight, { duration: 450, easing: EASE_OUT })}
      style={{
        position: 'relative',
        flex: `0 0 ${stacked ? UMAP_PANE_HEIGHT : UMAP_PANE_WIDTH}`,
        // The left icon rail overlays the page's left edge.
        paddingLeft: !stacked && side === 'left' && railVisible ? HEADER_HEIGHT : 0,
        boxSizing: 'border-box',
        background: VIEWER_BACKGROUND[theme.palette.mode],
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
          controller={CONTROLLER}
          layers={revealedLayers}
        />
        <div
          style={{
            position: 'absolute',
            top: 12,
            left: 16,
            pointerEvents: 'none',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            color: theme.palette.text.primary,
          }}
        >
          <Icon icon="material-symbols-light:bubble-chart-outline" width={20} height={20} />
          <Typography
            variant="caption"
            sx={{ fontWeight: 600, letterSpacing: '0.08em', color: 'text.primary' }}
          >
            UMAP
          </Typography>
          {colorLabel && (
            <Typography
              key={colorLabel}
              variant="caption"
              sx={{ color: 'text.secondary', ...enter(slideInLeft, { duration: 280 }) }}
            >
              ({colorLabel})
            </Typography>
          )}
        </div>
        {expressionRange && (
          <Box
            sx={enter(popIn)}
            style={{
              position: 'absolute',
              top: 12,
              right: 12,
              display: 'flex',
              alignItems: 'stretch',
              gap: 8,
              padding: '10px 12px',
              borderRadius: 12,
              background: theme.palette.background.paper,
              boxShadow: theme.shadows[3],
              opacity: 0.92,
              pointerEvents: 'none',
            }}
          >
            <div
              style={{ width: 12, height: 120, borderRadius: 6, background: VIRIDIS_GRADIENT }}
            />
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                color: theme.palette.text.primary,
                fontSize: '0.7rem',
                lineHeight: 1,
              }}
            >
              <span>{formatContinuousValue(expressionRange[1])}</span>
              <span>{formatContinuousValue(expressionRange[0])}</span>
            </div>
          </Box>
        )}
        {status === 'loading' ? (
          <LoadingPill text="loading UMAP…" />
        ) : (
          status === 'ready' &&
          loadingText && (
            // Recolors usually land within a frame or two; only a slow one shows.
            <LoadingPill text={loadingText} delay={150} />
          )
        )}
        {status === 'error' && (
          <Typography
            variant="body2"
            color="text.secondary"
            sx={{ position: 'absolute', top: 40, left: 16, pointerEvents: 'none' }}
          >
            UMAP is not available for this data set
          </Typography>
        )}
      </div>
    </Box>
  );
};

export default UmapPane;
