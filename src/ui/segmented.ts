import type { SxProps, Theme } from '@mui/material';

// A ToggleButtonGroup drawn as a segmented control: a tinted track with the chosen
// option raised on it. Shared by the transcripts "View as" and UMAP position toggles.
export const segmentedToggleSx: SxProps<Theme> = {
  flexGrow: 1,
  p: '3px',
  gap: '2px',
  borderRadius: '10px',
  backgroundColor: 'action.hover',
  '& .MuiToggleButtonGroup-grouped': {
    border: 0,
    borderRadius: '8px !important',
    flex: 1,
    py: 0.375,
    px: 0.5,
    fontSize: '0.7rem',
    lineHeight: 1.25,
    whiteSpace: 'nowrap',
    minWidth: 0,
    textTransform: 'none',
    color: 'text.secondary',
    transition: 'background-color 150ms, color 150ms, box-shadow 150ms',
  },
  '& .MuiToggleButtonGroup-grouped.Mui-selected': {
    color: 'text.primary',
    fontWeight: 600,
    backgroundColor: 'background.paper',
    boxShadow: 1,
    '&:hover': { backgroundColor: 'background.paper' },
  },
};
