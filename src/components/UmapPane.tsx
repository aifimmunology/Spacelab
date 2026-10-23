import type React from 'react';
import { useState } from 'react';

import { OrthographicView } from '@deck.gl/core';
import DeckGL from '@deck.gl/react';
import { useTheme } from '@mui/material/styles';

import { HEADER_HEIGHT } from '../config/constants';

export type UmapSide = 'left' | 'right';

export const UMAP_PANE_WIDTH = '40vw';

const VIEW = new OrthographicView({ id: 'umap', controller: true });

// Second DeckGL canvas shown beside the tissue view; no layers yet.
const UmapPane: React.FC<{ side: UmapSide }> = ({ side }) => {
  const theme = useTheme();
  const [viewState, setViewState] = useState<any>({ target: [0, 0, 0], zoom: 0 });

  return (
    <div
      style={{
        position: 'relative',
        flex: `0 0 ${UMAP_PANE_WIDTH}`,
        // The left icon rail overlays the page's left edge.
        paddingLeft: side === 'left' ? HEADER_HEIGHT : 0,
        boxSizing: 'border-box',
        background: theme.palette.background.paper,
        [side === 'left' ? 'borderRight' : 'borderLeft']: `1px solid ${theme.palette.divider}`,
      }}
    >
      <div style={{ position: 'relative', width: '100%', height: '100%' }}>
        <DeckGL
          views={VIEW}
          viewState={viewState}
          onViewStateChange={({ viewState: vs }: { viewState: any }) => setViewState(vs)}
          controller
          layers={[]}
        />
      </div>
    </div>
  );
};

export default UmapPane;
