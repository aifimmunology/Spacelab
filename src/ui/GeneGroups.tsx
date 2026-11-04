import * as React from 'react';
import {
  Box,
  ButtonBase,
  Chip,
  Collapse,
  Divider,
  Checkbox,
  Tooltip,
  Typography,
} from '@mui/material';
import { Icon as IconifyIcon } from '@iconify/react';

import type { TranscriptsDropdownSelectionType } from '../config/types';
import type { ResolvedGeneGroup } from '../utils/geneGroups';
import { enter, slideInLeft, stagger } from './motion';

type SetState<T> = (action: T | ((prev: T) => T)) => void;

interface GeneGroupsProps {
  groups: ResolvedGeneGroup[];
  selection: TranscriptsDropdownSelectionType;
  setSelection: SetState<TranscriptsDropdownSelectionType>;
}

// The manifest's gene groups: one quiet row per group with a switch that turns all of its genes
// on or off, and (expanded) a chip per gene for toggling them one by one. The whole section
// folds away so it doesn't crowd the gene list below.
export function GeneGroups({ groups, selection, setSelection }: GeneGroupsProps) {
  const [sectionOpen, setSectionOpen] = React.useState(true);
  const [open, setOpen] = React.useState<Record<string, boolean>>({});
  const selected = React.useMemo(() => new Set(selection.map((g) => g.value)), [selection]);

  const setGroup = (group: ResolvedGeneGroup, on: boolean) => {
    const values = new Set(group.genes.map((g) => g.value));
    setSelection((prev) => {
      if (!on) return prev.filter((g) => !values.has(g.value));
      const have = new Set(prev.map((g) => g.value));
      return [...prev, ...group.genes.filter((g) => !have.has(g.value))];
    });
  };

  const toggleGene = (gene: { label: string; value: number }) =>
    setSelection((prev) =>
      prev.some((g) => g.value === gene.value)
        ? prev.filter((g) => g.value !== gene.value)
        : [...prev, gene],
    );

  const nGroupsOn = groups.filter((g) => g.genes.some((x) => selected.has(x.value))).length;

  return (
    <Box sx={{ mt: 2.5, mb: 2.5 }}>
      <ButtonBase
        onClick={() => setSectionOpen((v) => !v)}
        aria-expanded={sectionOpen}
        aria-label={`${sectionOpen ? 'Collapse' : 'Expand'} gene groups`}
        sx={{ display: 'flex', width: '100%', justifyContent: 'flex-start', gap: 0.5, mb: 0.5 }}
      >
        <IconifyIcon
          icon="material-symbols-light:chevron-right"
          width={18}
          height={18}
          style={{
            transform: sectionOpen ? 'rotate(90deg)' : 'none',
            transition: 'transform 180ms',
          }}
        />
        <Typography
          variant="caption"
          sx={{
            color: 'text.secondary',
            fontWeight: 600,
            letterSpacing: '0.04em',
            textTransform: 'uppercase',
          }}
        >
          Gene groups
        </Typography>
        <Typography variant="caption" sx={{ ml: 'auto', color: 'text.disabled' }}>
          {nGroupsOn > 0 ? `${nGroupsOn} of ${groups.length} on` : `${groups.length}`}
        </Typography>
      </ButtonBase>
      <Collapse in={sectionOpen}>
        <Box
          sx={{
            maxHeight: 'min(260px, 32vh)',
            overflowX: 'hidden',
            overflowY: 'auto',
            scrollbarWidth: 'thin',
          }}
        >
          {groups.map((group, i) => {
            const nOn = group.genes.filter((g) => selected.has(g.value)).length;
            const allOn = group.genes.length > 0 && nOn === group.genes.length;
            const isOpen = !!open[group.name];
            return (
              <Box key={group.name} sx={{ ...enter(slideInLeft, { delay: stagger(i, 24, 6) }) }}>
                <Box
                  sx={{
                    display: 'flex',
                    alignItems: 'center',
                    borderRadius: 2,
                    pr: 0.5,
                    transition: 'background-color 150ms',
                    '&:hover': { backgroundColor: 'action.hover' },
                  }}
                >
                  <ButtonBase
                    onClick={() => setOpen((prev) => ({ ...prev, [group.name]: !isOpen }))}
                    aria-expanded={isOpen}
                    aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${group.name}`}
                    sx={{
                      flexGrow: 1,
                      minWidth: 0,
                      justifyContent: 'flex-start',
                      gap: 1,
                      pl: 1,
                      py: 1,
                      borderRadius: 2,
                      textAlign: 'left',
                    }}
                  >
                    <Box
                      sx={{
                        width: 6,
                        height: 6,
                        flexShrink: 0,
                        borderRadius: '50%',
                        backgroundColor: nOn > 0 ? 'primary.main' : 'transparent',
                        border: 1,
                        borderColor: nOn > 0 ? 'primary.main' : 'text.disabled',
                        transition: 'background-color 200ms, border-color 200ms',
                      }}
                    />
                    <Typography noWrap sx={{ fontSize: '0.8125rem', minWidth: 0 }}>
                      {group.name}
                    </Typography>
                    <Typography
                      variant="caption"
                      sx={{
                        flexShrink: 0,
                        color: 'text.secondary',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {nOn}/{group.genes.length}
                    </Typography>
                  </ButtonBase>
                  <Tooltip title={allOn ? 'Turn off all genes' : 'Turn on all genes'} arrow>
                    <span>
                      <Checkbox
                        size="small"
                        checked={allOn}
                        indeterminate={nOn > 0 && !allOn}
                        disabled={group.genes.length === 0}
                        onChange={() => setGroup(group, !allOn)}
                        slotProps={{ input: { 'aria-label': `Toggle all ${group.name} genes` } }}
                      />
                    </span>
                  </Tooltip>
                </Box>
                <Collapse in={isOpen} unmountOnExit>
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, pl: 3, pr: 1, py: 1 }}>
                    {group.genes.map((gene) => {
                      const on = selected.has(gene.value);
                      return (
                        <Chip
                          key={gene.value}
                          size="small"
                          label={gene.label}
                          color={on ? 'primary' : 'default'}
                          variant={on ? 'filled' : 'outlined'}
                          onClick={() => toggleGene(gene)}
                          aria-pressed={on}
                          sx={{ fontSize: '0.75rem' }}
                        />
                      );
                    })}
                    {group.missing > 0 && (
                      <Typography
                        variant="caption"
                        sx={{ alignSelf: 'center', color: 'text.disabled' }}
                      >
                        {group.missing} not in this panel
                      </Typography>
                    )}
                  </Box>
                </Collapse>
              </Box>
            );
          })}
        </Box>
      </Collapse>
      <Divider sx={{ mt: 1.5 }} />
    </Box>
  );
}
