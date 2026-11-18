import * as React from 'react';
import { Autocomplete, createFilterOptions, FormControl, TextField } from '@mui/material';

import { parseGeneTokens } from '../utils/geneGroups';
import {
  annotationFieldSx,
  annotationPopupSlotProps,
  dropdownInputSlotProps,
} from './dropdownStyle';

export type GeneOption = { label: string; value: number };

// Type to narrow past the first GENE_OPTION_LIMIT matches.
const GENE_OPTION_LIMIT = 200;
const filterGeneOptions = createFilterOptions<GeneOption>({ limit: GENE_OPTION_LIMIT });

interface GeneSearchProps {
  // The genes on offer, in the order to list them. Panels can hold 10k+ genes, so
  // build this once per change (the menus re-render on every pan/zoom frame).
  options: GeneOption[];
  // Picking a gene hands it over; the field never holds a selection.
  onPick: (gene: GeneOption) => void;
  // A pasted list (see parseGeneTokens), as the names it holds. Names are as typed:
  // the caller matches them to the panel.
  onPasteGenes: (names: string[]) => void;
  label?: string;
  placeholder?: string;
  disabled?: boolean;
}

// The gene dropdown shared by the Transcripts menu's Genes field and the custom group
// form: search the panel, or paste a delimited list to add every gene in it at once.
export function GeneSearch({
  options,
  onPick,
  onPasteGenes,
  label = 'Genes',
  placeholder = 'Search or paste genes to add',
  disabled,
}: GeneSearchProps) {
  const [input, setInput] = React.useState('');
  return (
    <FormControl fullWidth size="small">
      <Autocomplete
        options={options}
        filterOptions={filterGeneOptions}
        value={null}
        inputValue={input}
        onInputChange={(_, text, reason) => setInput(reason === 'reset' ? '' : text)}
        onChange={(_, picked) => {
          if (!picked) return;
          // MUI only resets the text when it differs from the pick's name.
          setInput('');
          onPick(picked);
        }}
        getOptionLabel={(option) => option.label}
        isOptionEqualToValue={(option, value) => option.value === value.value}
        renderInput={(params) => (
          <TextField
            {...params}
            label={label}
            variant="outlined"
            disabled={disabled}
            slotProps={dropdownInputSlotProps(params, 'material-symbols-light:genetics')}
            placeholder={placeholder}
            // Handles commas / semicolons / whitespace / newlines as well as
            // Python-style quoted lists, e.g. "AIM2", "MS4A1" or ['AIM2', 'MS4A1'].
            // A single bare token with no delimiter/quote falls through to normal
            // paste-to-filter.
            onPaste={(e) => {
              const text = e.clipboardData.getData('text');
              if (!text || !/[\s,;'"[\]]/.test(text)) return;
              e.preventDefault();
              const tokens = parseGeneTokens(text);
              if (tokens.length > 0) onPasteGenes(tokens);
            }}
          />
        )}
        disabled={disabled}
        fullWidth
        size="small"
        sx={annotationFieldSx}
        slotProps={annotationPopupSlotProps}
      />
    </FormControl>
  );
}
