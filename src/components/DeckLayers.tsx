import type React from 'react';
import { useCallback, useEffect, useMemo, useRef } from 'react';

import { Box } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { OrthographicView, type Deck } from '@deck.gl/core';
import DeckGL from '@deck.gl/react';
import { DetailView, OverviewView } from '@hms-dbmi/viv';

import type { useImageLayer } from './ImageLayer';
import { SCROLL_ZOOM_SPEED } from '../config/constants';
import SizeLegend from '../ui/SizeLegend';
import { type Opaque, opaque } from '../utils/opaque';
import type { UmapStatus } from './umapData';
import UmapPane, { tissueFrame, useUmapStacked, type UmapSide } from './UmapPane';
import { useRevealLayers } from './revealLayers';

const EMPTY_UMAP = { coordinates: opaque(null), status: 'idle' as UmapStatus };

// Flatten a layer hook's output (single layer, array, or null) into an array.
const toLayerArray = (layers: any): any[] =>
  layers ? (Array.isArray(layers) ? layers : [layers]) : [];

interface DeckLayersProps {
  deckRef: React.RefObject<{ deck: typeof Deck } | null>;
  image: ReturnType<typeof useImageLayer>;
  cellsLayers: any;
  transcriptLayers: any;
  onInteractionEnd?: () => void; // a drag, pan or zoom settled
  // Drawn above everything else (the lasso selection outline).
  overlayLayers?: any[];
  // When false, the minimap (overview view + its border box) is hidden — used by
  // the "hide UI" clean view. The scale bar always stays.
  showMinimap?: boolean;
  // Floats over the tissue, just below the minimap (the transcripts color legends).
  legend?: React.ReactNode;
  // Side of the tissue view that hosts the UMAP canvas; null hides it.
  umapSide?: UmapSide | null;
  umap?: {
    coordinates: Opaque<Float32Array | null>;
    status: UmapStatus;
    colors?: Opaque<Uint8Array | null>;
    getTooltip?: (index: number) => string | null;
    highlightIndices?: Opaque<Uint32Array | null>;
    colorLabel?: string;
    expressionRange?: [number, number] | null;
  };
  umapPointSize?: number;
}

// viv's DetailView hard-codes `controller: true` and ignores a controller option, so
// rebuild its deck.gl view with ours to apply the wheel-zoom speed.
const DETAIL_CONTROLLER = { scrollZoom: { speed: SCROLL_ZOOM_SPEED } };
const baseDetailView = new DetailView({
  id: 'detail',
  height: '100%',
  width: '100%',
} as any).getDeckGlView();
const detailView = new OrthographicView({
  ...(baseDetailView.props as any),
  controller: DETAIL_CONTROLLER,
});

// Renders the DeckGL canvas: composes the image, cells, and transcript layers
// into the detail/overview views, plus the minimap box and scale-bar overlays.
const DeckLayers: React.FC<DeckLayersProps> = ({
  deckRef,
  image,
  cellsLayers,
  transcriptLayers,
  onInteractionEnd,
  overlayLayers,
  showMinimap = true,
  legend = null,
  umapSide = null,
  umap = EMPTY_UMAP,
  umapPointSize,
}) => {
  const dataLayers = useMemo(
    () => [...toLayerArray(cellsLayers), ...toLayerArray(transcriptLayers)],
    [cellsLayers, transcriptLayers],
  );
  const layers = [...useRevealLayers(dataLayers), ...toLayerArray(overlayLayers)];

  const tissueRef = useRef<HTMLDivElement>(null);
  const { setViewSize } = image;
  useEffect(() => {
    const el = tissueRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height)
        setViewSize((prev) =>
          prev.width === width && prev.height === height ? prev : { width, height },
        );
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [setViewSize]);

  const stacked = useUmapStacked();

  const handleInteractionState = useCallback(
    (s: { isDragging?: boolean; isPanning?: boolean; isZooming?: boolean }) => {
      if (!s.isDragging && !s.isPanning && !s.isZooming) onInteractionEnd?.();
    },
    [onInteractionEnd],
  );

  return (
    <>
      <div
        style={{
          display: 'flex',
          flexDirection: stacked ? 'column' : 'row',
          width: '100vw',
          // The parent is already the window minus the header; 100vh overshot it and
          // let the page scroll the header out of view.
          height: '100%',
          overflow: 'hidden',
        }}
      >
        {umapSide === 'left' && (
          <UmapPane side="left" railVisible={showMinimap} {...umap} pointSize={umapPointSize} />
        )}
        <div ref={tissueRef} style={{ position: 'relative', flex: 1, minWidth: 0, minHeight: 0 }}>
          <DeckGL
            ref={deckRef as any}
            layers={[
              ...image.imageLayers,

              image.boundingBoxLayer,

              ...layers,
            ]}
            layerFilter={({ layer, viewport }: { layer: any; viewport: any }) => {
              if (viewport.id === 'detail') {
                return layer.id !== 'overview-image-layer' && layer.id !== 'minimap-bounding-box';
              }
              if (viewport.id === 'overview') {
                return layer.id === 'overview-image-layer' || layer.id === 'minimap-bounding-box';
              }
              return true;
            }}
            views={[
              detailView,

              ...(showMinimap
                ? [
                    new OverviewView({
                      id: 'overview',
                      loader: image.loader?.data,
                      detailHeight: image.viewSize.height,
                      detailWidth: image.viewSize.width,
                      margin: 10,
                      scale: 2,
                      position: 'top-right',
                      // Bound both dimensions to the same range so the minimap's
                      // longer side is always 200px regardless of image aspect
                      // ratio. Without matching height bounds, portrait images
                      // fall back to viv's 350px maximumHeight default and the
                      // minimap renders oversized.
                      minimumWidth: 100,
                      maximumWidth: 200,
                      minimumHeight: 100,
                      maximumHeight: 200,
                      controller: false,
                    } as any).getDeckGlView(),
                  ]
                : []),
            ]}
            viewState={image.viewState}
            onViewStateChange={image.handleViewStateChange}
            onInteractionStateChange={handleInteractionState}
            //@ts-expect-error
            glOptions={{ preserveDrawingBuffer: true }}
            useDevicePixels
          />
        </div>
        {umapSide === 'right' && <UmapPane side="right" {...umap} pointSize={umapPointSize} />}
      </div>
      {/* Overlays are anchored to the tissue view, not the whole window. */}
      <div
        style={{
          position: 'absolute',
          ...tissueFrame(umapSide, stacked),
          pointerEvents: 'none',
        }}
      >
        {showMinimap && image.minimapBox && (
          <div
            id="minimap-outline"
            style={{
              position: 'absolute',
              top: 10,
              right: 10,
              width: image.minimapBox.width,
              height: image.minimapBox.height,
              border: '1px solid white',
              boxSizing: 'border-box',
              pointerEvents: 'none',
              zIndex: 1,
            }}
          />
        )}

        {legend && (
          <div
            style={{
              position: 'absolute',
              top: 10 + (showMinimap && image.minimapBox ? image.minimapBox.height + 10 : 0),
              right: 10,
              maxWidth: 'calc(100% - 20px)',
              pointerEvents: 'none',
            }}
          >
            <Box
              sx={{
                px: 1.25,
                py: 1,
                borderRadius: 2,
                border: 1,
                borderColor: 'divider',
                boxShadow: 2,
                bgcolor: (theme) => alpha(theme.palette.background.paper, 0.88),
                backdropFilter: 'blur(6px)',
              }}
            >
              {legend}
            </Box>
          </div>
        )}

        <SizeLegend viewState={image.viewState} omeTiffConfig={image.omeTiffConfig} />
      </div>
    </>
  );
};

export default DeckLayers;
