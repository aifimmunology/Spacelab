import React from 'react';

interface SizeLegendProps {
  viewState: any;
  omeTiffConfig: any;
}

const SizeLegend: React.FC<SizeLegendProps> = ({ viewState, omeTiffConfig }) => {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "10px",
        position: "absolute",
        bottom: "10px",
        right: "10px",
        zIndex: "1",
        color: "white",
        backgroundColor: "rgba(0, 0, 0, 0.7)",
        padding: "5px 10px",
        borderRadius: "5px",
        fontSize: "14px",
      }}
    >
      <div id="size-legend-text">
        {(() => {
          if (viewState?.detail?.zoom === undefined) return '... μm';

          const physicalSizeX = omeTiffConfig?.physical_size_x || 0.2125;
          const distanceUm = (physicalSizeX * 300) / Math.pow(2, viewState.detail.zoom);

          if (distanceUm >= 1000) {
            return `${Math.round(distanceUm / 1000)} mm`;
          } else if (distanceUm < 1) {
            return `${Math.round(distanceUm * 1000)} nm`;
          } else {
            return `${Math.round(distanceUm)} μm`;
          }
        })()}
      </div>

      <div
        style={{
          width: '300px',
          height: "10px",
          borderRight: "1px solid white",
          borderLeft: "1px solid white",
          borderBottom: "1px solid white",
        }}
      />
    </div>
  );
};

export default SizeLegend;