import React from "react";
import { DeckGL } from "@deck.gl/react";
import { ScatterplotLayer } from "@deck.gl/layers";

type MiniDeckProps = {
  className?: string;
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

export const UMAP: React.FC<MiniDeckProps> = ({ className }) => {
  const layers = [
    new ScatterplotLayer({
      id: "scatter-layer",
      data,
      getPosition: (d: any) => d.position,
      getRadius: (d: any) => d.size,
      getFillColor: [255, 0, 0],
      opacity: 0.8,
      pickable: true,
    }),
  ];

  return (
    <div
      className={`absolute top-4 right-4 w-64 h-40 border border-gray-700 rounded-lg shadow-lg overflow-hidden ${className || ""}`}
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
