import React from 'react';
import { formatScaleBarDistance } from '../utils/functions';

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

          return formatScaleBarDistance(distanceUm);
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