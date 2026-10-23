import type React from 'react';
import { useCallback, useMemo } from 'react';

import type { Deck } from '@deck.gl/core';
import DeckGL from '@deck.gl/react';
import { DetailView, OverviewView } from '@hms-dbmi/viv';

import type { useImageLayer } from './ImageLayer';
import SizeLegend from '../ui/SizeLegend';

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
}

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
}) => {
  const layers = useMemo(
    () => [
      ...toLayerArray(cellsLayers),
      ...toLayerArray(transcriptLayers),
      ...toLayerArray(overlayLayers),
    ],
    [cellsLayers, transcriptLayers, overlayLayers],
  );

  const handleInteractionState = useCallback(
    (s: { isDragging?: boolean; isPanning?: boolean; isZooming?: boolean }) => {
      if (!s.isDragging && !s.isPanning && !s.isZooming) onInteractionEnd?.();
    },
    [onInteractionEnd],
  );

  return (
    <>
      <div style={{ width: '100vw', height: '100vh', overflow: 'hidden' }}>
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
            new DetailView({
              id: 'detail',
              height: '100%',
              width: '100%',
              controller: true,
            } as any).getDeckGlView(),

            ...(showMinimap
              ? [
                  new OverviewView({
                    id: 'overview',
                    loader: image.loader?.data,
                    detailHeight: window.innerHeight,
                    detailWidth: window.innerWidth,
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

      <SizeLegend viewState={image.viewState} omeTiffConfig={image.omeTiffConfig} />
    </>
  );
};

export default DeckLayers;
