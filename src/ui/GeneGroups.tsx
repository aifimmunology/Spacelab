import * as React from 'react';
import {
  Box,
  ButtonBase,
  Checkbox,
  Collapse,
  IconButton,
  Tooltip,
  Typography,
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import { Icon as IconifyIcon } from '@iconify/react';

import type { TranscriptsDropdownSelectionType } from '../config/types';
import type { ResolvedGeneGroup } from '../utils/geneGroups';
import { enter, slideInLeft, stagger } from './motion';
import { TOUCH } from './touch';

type SetState<T> = (action: T | ((prev: T) => T)) => void;
type Gene = { label: string; value: number };

interface GeneGroupSectionProps {
  // A manifest group, or the "Other genes" group of genes added that are in none.
  group: ResolvedGeneGroup;
  index: number;
  selected: Set<number>;
  // Without it the section only lists and folds: no checkbox and no add-chips.
  setSelection?: SetState<TranscriptsDropdownSelectionType>;
  // Called with the genes the header's checkbox turns off.
  onGenesOff?: (genes: Gene[]) => void;
  // Given the group's key; set for the user's own groups, which get an edit button.
  // Stable, so the section can bail out.
  onEdit?: (groupKey: string) => void;
  // Identifies the group to onToggleOpen.
  groupKey: string;
  open: boolean;
  // Given the group's key and whether it is open now; stable, so the section can bail out.
  onToggleOpen: (groupKey: string, open: boolean) => void;
  // Set when the gene shown alone (or coloring the cells) is in this group: the header
  // then wears the row's highlight, so the gene can be found again with the group folded.
  // Says why, for the tooltip; a string, so the memoized section still bails out.
  highlight?: string;
  // Transcripts of the group's selected genes, once loaded.
  total: number;
  // The selected genes' colors and counts, drawn as one bar while the group is folded.
  composition: { color: [number, number, number]; n: number }[];
  // The group's gene rows, as the gene list draws them.
  children: React.ReactNode;
}

// One gene group in the transcripts gene list: a header that turns all of its genes
// on or off and totals their transcripts, with the group's selected genes listed
// under it and its other genes offered as chips. Folded, it keeps a bar of its
// genes' shares so the group still reads at a glance.
// Memoized: the menus re-render on every pan/zoom frame, and a folded group's props
// (stable callbacks, memoized group and composition, no children) don't change then.
export const GeneGroupSection = React.memo(function GeneGroupSection({
  group,
  index,
  selected,
  setSelection,
  onGenesOff,
  onEdit,
  open,
  groupKey,
  onToggleOpen,
  highlight,
  total,
  composition,
  children,
}: GeneGroupSectionProps) {
  const { name, genes } = group;
  const nOn = genes.filter((g) => selected.has(g.value)).length;
  const allOn = genes.length > 0 && nOn === genes.length;
  const addable = setSelection ? genes.filter((g) => !selected.has(g.value)) : [];
  const compositionSum = composition.reduce((a, c) => a + c.n, 0);

  const setGroup = (on: boolean) => {
    const values = new Set(genes.map((g) => g.value));
    if (!on) onGenesOff?.(genes);
    setSelection?.((prev) => {
      if (!on) return prev.filter((g) => !values.has(g.value));
      const have = new Set(prev.map((g) => g.value));
      return [...prev, ...genes.filter((g) => !have.has(g.value))];
    });
  };
  const addGene = (gene: Gene) =>
    setSelection?.((prev) => (prev.some((g) => g.value === gene.value) ? prev : [...prev, gene]));

  return (
    <Box sx={{ mb: 0.5, ...enter(slideInLeft, { delay: stagger(index, 24, 6) }) }}>
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          borderRadius: '8px',
          // Same tint and ring as the highlighted gene's row.
          backgroundColor: highlight
            ? (theme) => alpha(theme.palette.primary.main, 0.12)
            : nOn > 0
              ? 'action.hover'
              : 'transparent',
          boxShadow: (theme) =>
            highlight ? `inset 0 0 0 1px ${alpha(theme.palette.primary.main, 0.5)}` : 'none',
          transition: 'background-color 150ms, box-shadow 200ms',
          '&:hover': { backgroundColor: highlight ? undefined : 'action.selected' },
          '&:hover .group-edit, &:focus-within .group-edit': { opacity: 1 },
        }}
      >
        <ButtonBase
          onClick={() => onToggleOpen(groupKey, open)}
          aria-expanded={open}
          aria-label={`${open ? 'Collapse' : 'Expand'} ${name}`}
          sx={{
            flexGrow: 1,
            minWidth: 0,
            justifyContent: 'flex-start',
            gap: 0.75,
            pl: 0.5,
            py: 0.75,
            borderRadius: '8px',
            textAlign: 'left',
            [TOUCH]: { py: 1.25 },
          }}
        >
          <IconifyIcon
            icon="material-symbols-light:chevron-right"
            width={18}
            height={18}
            style={{
              flexShrink: 0,
              transform: open ? 'rotate(90deg)' : 'none',
              transition: 'transform 180ms',
              opacity: 0.7,
            }}
          />
          <Typography
            noWrap
            sx={{
              fontSize: '0.8125rem',
              fontWeight: nOn > 0 ? 600 : 400,
              color: nOn > 0 ? 'text.primary' : 'text.secondary',
              minWidth: 0,
            }}
          >
            {name}
          </Typography>
          <Typography
            variant="caption"
            sx={{
              flexShrink: 0,
              color: nOn > 0 ? 'primary.main' : 'text.disabled',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {setSelection ? `${nOn}/${genes.length}` : nOn}
          </Typography>
          {highlight && (
            <Tooltip title={highlight} arrow>
              <Box component="span" sx={{ display: 'flex', flexShrink: 0, color: 'primary.main' }}>
                <IconifyIcon icon="material-symbols-light:visibility-outline" width={15} />
              </Box>
            </Tooltip>
          )}
          {/* Folded: the genes' shares in one bar, so the group's makeup stays visible. */}
          {!open && compositionSum > 0 && (
            <Box
              aria-hidden
              sx={{
                display: 'flex',
                flex: '1 1 32px',
                maxWidth: 72,
                height: 4,
                ml: 0.5,
                borderRadius: 2,
                overflow: 'hidden',
                gap: '1px',
              }}
            >
              {composition.map((c, k) => (
                <Box
                  // biome-ignore lint/suspicious/noArrayIndexKey: segments follow the gene order
                  key={k}
                  sx={{
                    flexGrow: c.n,
                    minWidth: 2,
                    backgroundColor: `rgb(${c.color.join(',')})`,
                  }}
                />
              ))}
            </Box>
          )}
          {total > 0 && (
            <Typography
              variant="caption"
              sx={{
                flexShrink: 0,
                ml: 'auto',
                color: 'text.secondary',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {total.toLocaleString()}
            </Typography>
          )}
        </ButtonBase>
        {onEdit && (
          <Tooltip title="Edit group" arrow>
            <IconButton
              className="group-edit"
              size="small"
              aria-label={`Edit ${name}`}
              onClick={() => onEdit(groupKey)}
              sx={{
                p: 0.5,
                color: 'text.secondary',
                opacity: 0.45,
                transition: 'opacity 150ms',
                [TOUCH]: { opacity: 1, p: 0.75 },
              }}
            >
              <IconifyIcon icon="material-symbols-light:edit-outline" width={17} height={17} />
            </IconButton>
          </Tooltip>
        )}
        {setSelection && (
          <Tooltip title={allOn ? 'Turn off all genes' : 'Turn on all genes'} arrow>
            <Checkbox
              size="small"
              checked={allOn}
              indeterminate={nOn > 0 && !allOn}
              onChange={() => setGroup(!allOn)}
              slotProps={{ input: { 'aria-label': `Toggle all ${name} genes` } }}
              sx={{ p: 0.5, mx: 0.25 }}
            />
          </Tooltip>
        )}
      </Box>

      <Collapse in={open} unmountOnExit>
        {/* The guide line ties the genes to their group's header. */}
        <Box sx={{ ml: 1.25, pl: 0.75, borderLeft: '1px solid', borderColor: 'divider', mt: 0.25 }}>
          {children}
          {(addable.length > 0 || (setSelection && group.missing > 0)) && (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, py: 0.5, pl: 0.25 }}>
              {addable.map((gene) => (
                <ButtonBase
                  key={gene.value}
                  onClick={() => addGene(gene)}
                  aria-label={`Add ${gene.label}`}
                  sx={{
                    gap: 0.25,
                    pl: 0.5,
                    pr: 0.75,
                    py: 0.125,
                    borderRadius: '6px',
                    border: '1px dashed',
                    borderColor: 'divider',
                    color: 'text.secondary',
                    fontSize: '0.7rem',
                    transition: 'border-color 150ms, color 150ms',
                    '&:hover': { borderColor: 'primary.main', color: 'primary.main' },
                    [TOUCH]: { py: 0.5 },
                  }}
                >
                  <IconifyIcon icon="material-symbols-light:add" width={14} height={14} />
                  {gene.label}
                </ButtonBase>
              ))}
              {group.missing > 0 && (
                <Typography
                  variant="caption"
                  sx={{ alignSelf: 'center', color: 'text.disabled', fontSize: '0.7rem' }}
                >
                  {group.missing} not in this panel
                </Typography>
              )}
            </Box>
          )}
        </Box>
      </Collapse>
    </Box>
  );
});
