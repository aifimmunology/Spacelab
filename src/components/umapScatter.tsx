import React from "react";
import { DeckGL } from "@deck.gl/react";
import { ScatterplotLayer } from "@deck.gl/layers";
import { OrthographicView, OrthographicViewState} from '@deck.gl/core';

type MiniDeckProps = {
  deckBgColor?: string;
  umapCoords? : Float32Array
umapStats? : {xMin: number,xMax: number,xAvg: number,yMin: number,yMax: number,yAvg: number}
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

export const UMAP: React.FC<MiniDeckProps> = ({ deckBgColor, umapCoords, umapStats}) => {

// find dim with largest range
  const xRange = umapStats ? umapStats.xMax - umapStats.xMin : 1;
  const yRange = umapStats ? umapStats.yMax - umapStats.yMin : 1;
  const convertedDistance = xRange > yRange ? xRange : yRange;
  const zoom = Math.log2(300 / convertedDistance);

  const initialViewState: OrthographicViewState = umapStats
    ? {
        target: [umapStats.xAvg, umapStats.yAvg] as [number, number], 
        zoom: zoom,
        minZoom: zoom-1,
        maxZoom: zoom+4,
        }
    : INITIAL_VIEW_STATE;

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
        radiusScale: 0.05,
        radiusMinPixels: 0.25,
        getRadius: 0.25,
        lineWidthMinPixels: 1,
        pickable: false,
    }),
  ];

  return (
    <div
    >
      <DeckGL
        views={new OrthographicView({ flipY: false,})}
        initialViewState={initialViewState}
        controller={true}
        layers={layers}
      >
      </DeckGL>
    </div>
  );
};
