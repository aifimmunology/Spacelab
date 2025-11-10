import React from "react";
import { DeckGL } from "@deck.gl/react";
import { ScatterplotLayer } from "@deck.gl/layers";

type MiniDeckProps = {
  deckBgColor?: string;
  umapCoords? : Float32Array
};

const INITIAL_VIEW_STATE = {
  longitude: -122.43,
  latitude: 37.76,
  zoom: 11,
  pitch: 0,
  bearing: 0,
};

const data = [
  { position: [-122.45, 37.78], size: 100 },
  { position: [-122.4, 37.76], size: 200 },
];

export const UMAP: React.FC<MiniDeckProps> = ({ deckBgColor, umapCoords}) => {
    console.log('umapCoords in UMAP component', umapCoords);
  const layers = [
    new ScatterplotLayer({
        id: `umap-scatter-layer`,
        data: { length: umapCoords ? umapCoords.length / 2 : 0 },
        getPosition: (d, { index }) => [
            umapCoords? umapCoords[index * 2] : 0,
            umapCoords? umapCoords[index * 2 + 1] : 0,
        ],
        getFillColor: [0, 128, 255],
        filled: true,
        radiusScale: 10,
        radiusMinPixels: 1,
        getRadius: 0.25,
        lineWidthMinPixels: 1,
        pickable: false,
    }),
  ];

  return (
    <div
    >
      <DeckGL
        initialViewState={INITIAL_VIEW_STATE}
        controller={true}
        layers={layers}
      >
      </DeckGL>
    </div>
  );
};
