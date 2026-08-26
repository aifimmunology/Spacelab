import type * as React from 'react';
import { Box, Typography, ToggleButton, ToggleButtonGroup } from '@mui/material';

export default function ViewCellsPolygonsAsToggle({
  cellsMenuAlignment,
  handleCellsMenuTypeChange,
}: any) {
  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mt: 2 }}>
        <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>View cells as</Typography>
        <ToggleButtonGroup
          color="primary"
          value={cellsMenuAlignment}
          exclusive
          onChange={handleCellsMenuTypeChange}
          aria-label="Platform"
          size="small"
        >
          <ToggleButton value="solid">Solid</ToggleButton>
          <ToggleButton value="outline">Outline</ToggleButton>
        </ToggleButtonGroup>
      </Box>

      {cellsMenuAlignment === 'solid' ? (
        <Box sx={{ mt: 2, width: 300 }}></Box>
      ) : (
        <Box sx={{ mt: 2, width: 300, mb: 1 }}></Box>
      )}
    </Box>
  );
}
