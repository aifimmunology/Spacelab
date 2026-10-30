import type React from 'react';
import { useTheme } from '@mui/material/styles';
import { niceScaleBarDistance } from '../utils/functions';

interface SizeLegendProps {
  viewState: any;
  omeTiffConfig: any;
}

// Target on-screen bar length (px). The bar snaps to whatever "nice" round
// distance sits closest to this, so its actual rendered width breathes around
// this value (roughly 0.67x–1.33x) as you zoom — the transition below animates
// those changes so they grow/shrink smoothly rather than jumping.
const TARGET_PX = 150;

const SizeLegend: React.FC<SizeLegendProps> = ({ viewState, omeTiffConfig }) => {
  // Light mode: white box, black text and bar. Dark mode keeps the dark box.
  const light = useTheme().palette.mode === 'light';
  const ink = light ? 'black' : 'white';
  const zoom = viewState?.detail?.zoom;
  const ready = zoom !== undefined;

  // µm represented by a single screen pixel at the current zoom.
  const physicalSizeX = omeTiffConfig?.physical_size_x || 0.2125;
  const umPerPixel = ready ? physicalSizeX / 2 ** zoom : 0;

  // Snap the ~TARGET_PX-worth of distance to a clean round number, then derive
  // the bar's pixel width from that snapped distance so the label and the bar
  // always agree.
  const { distanceUm, label } = niceScaleBarDistance(umPerPixel * TARGET_PX);
  const barWidthPx = ready && umPerPixel > 0 ? distanceUm / umPerPixel : TARGET_PX;

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '10px',
        position: 'absolute',
        bottom: '10px',
        right: '10px',
        zIndex: '1',
        color: ink,
        backgroundColor: light ? 'rgba(255, 255, 255, 0.8)' : 'rgba(0, 0, 0, 0.7)',
        padding: '5px 10px',
        borderRadius: '5px',
        fontSize: '14px',
      }}
    >
      <div id="size-legend-text">{ready ? label : '… μm'}</div>

      <div
        id="size-legend-bar"
        style={{
          width: `${barWidthPx}px`,
          height: '4px',
          backgroundColor: ink,
          borderRadius: '2px',
          // Smoothly grow/shrink the bar as the snapped distance steps between
          // nice values during zoom, instead of snapping instantly.
          transition: 'width 250ms ease',
        }}
      />
    </div>
  );
};

export default SizeLegend;
