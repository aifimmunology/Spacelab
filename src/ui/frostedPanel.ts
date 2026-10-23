import { alpha, type Theme } from '@mui/material/styles';

// Panels that slide over the tissue let a little of it show through, blurred so
// the text on top stays readable. Shared by every sidebar that opens.
const PANEL_OPACITY = 0.85;
const PANEL_BLUR = 'blur(15px)';

export const frostedPaper = (theme: Theme) => ({
  backgroundColor: alpha(theme.palette.background.paper, PANEL_OPACITY),
  backdropFilter: PANEL_BLUR,
  // Safari still needs the prefixed property.
  WebkitBackdropFilter: PANEL_BLUR,
});
