import type React from 'react';
import { InputAdornment } from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import { Icon } from '@iconify/react';

// The look shared by the sidebar's searchable dropdowns (cell annotations, genes,
// markers): a softly tinted, rounded field with a focus ring, a leading icon, and a
// rounded popup with pill-shaped options.
export const annotationFieldSx = (theme: Theme) => {
  const ink = theme.palette.text.primary;
  const accent = theme.palette.primary.main;
  const ease = 'background-color 150ms, border-color 150ms, box-shadow 150ms';
  return {
    '& .MuiOutlinedInput-root': {
      borderRadius: '10px',
      backgroundColor: alpha(ink, 0.04),
      transition: ease,
      '& fieldset': { borderColor: alpha(ink, 0.12), transition: ease },
      '&:hover': { backgroundColor: alpha(ink, 0.07) },
      '&:hover fieldset': { borderColor: alpha(ink, 0.28) },
      '&.Mui-focused': {
        backgroundColor: 'transparent',
        boxShadow: `0 0 0 3px ${alpha(accent, 0.18)}`,
      },
      '&.Mui-focused fieldset': { borderColor: accent, borderWidth: 1 },
    },
  };
};

export const annotationPopupSlotProps = {
  paper: {
    sx: (theme: Theme) => ({
      mt: 0.5,
      borderRadius: '12px',
      backgroundImage: 'none',
      border: `1px solid ${alpha(theme.palette.text.primary, 0.08)}`,
      boxShadow: `0 8px 24px ${alpha('#000', 0.18)}`,
    }),
  },
  listbox: {
    sx: (theme: Theme) => ({
      p: 0.5,
      '& .MuiAutocomplete-option': {
        minHeight: 36,
        borderRadius: '8px',
        fontSize: '0.875rem',
        '&.Mui-focused': { backgroundColor: alpha(theme.palette.text.primary, 0.06) },
        '&[aria-selected="true"]': {
          backgroundColor: alpha(theme.palette.primary.main, 0.14),
          fontWeight: 600,
        },
        '&[aria-selected="true"].Mui-focused': {
          backgroundColor: alpha(theme.palette.primary.main, 0.2),
        },
      },
    }),
  },
};

// The field's leading icon, ahead of anything MUI puts there (a multi-select's chips).
const leadingIcon = (icon: string, existing?: React.ReactNode) => (
  <>
    <InputAdornment position="start" sx={{ mr: 0.75, color: 'text.secondary' }}>
      <Icon icon={icon} width={20} height={20} />
    </InputAdornment>
    {existing}
  </>
);

// The TextField `slotProps` for an Autocomplete's renderInput: its own bindings plus
// the leading icon. The label stays raised so it never sits on top of the icon.
// `endAdornment` replaces MUI's when given (e.g. to add a spinner).
export const dropdownInputSlotProps = (
  // MUI's AutocompleteRenderInputParams; its slotProps/InputProps split varies by version.
  params: any,
  icon: string,
  endAdornment?: React.ReactNode,
) => {
  const inputBindings = params.slotProps?.input ?? params.InputProps;
  return {
    ...params.slotProps,
    inputLabel: { ...params.slotProps?.inputLabel, shrink: true },
    input: {
      ...inputBindings,
      startAdornment: leadingIcon(icon, inputBindings?.startAdornment),
      ...(endAdornment !== undefined && { endAdornment }),
    },
  };
};
