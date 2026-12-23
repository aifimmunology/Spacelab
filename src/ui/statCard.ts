import type { Theme } from '@mui/material';
import { alpha } from '@mui/material/styles';

// A faint card around a tool's result: what was caught, and what can be done with it.
// Shared by the lasso's selection and the gradient tool's line summary so they match.
export const statCardSx = (theme: Theme) => ({
  p: 1.5,
  borderRadius: '12px',
  backgroundColor: alpha(theme.palette.text.primary, 0.04),
  boxShadow: `inset 0 0 0 1px ${alpha(theme.palette.text.primary, 0.08)}`,
});
