import * as React from 'react';
import {
  Alert,
  Box,
  ButtonBase,
  IconButton,
  InputAdornment,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import { Icon } from '@iconify/react';

import type { UmapColorOption, UmapSide } from '../components/UmapPane';
import { type GeneGroup, groupKey } from '../utils/geneGroups';
import { annotationFieldSx } from './dropdownStyle';
import { GeneGroupSection } from './GeneGroups';
import { enter, slideInLeft, stagger } from './motion';
import { segmentedToggleSx } from './segmented';
import { TOUCH } from './touch';

// Past this many genes the list gets a filter field.
const FILTER_AT = 8;
const OTHER_GENES = '\u0000other';
const GREY: [number, number, number] = [128, 128, 128];

// One group of the gene list, with everything GeneGroupSection takes built once, so
// the memoized section can bail out when nothing about the group changed.
const section = <O extends GeneOption>(key: string, name: string, rows: O[]) => {
  const genes = rows.map((o, k) => ({ label: o.label, value: k }));
  return {
    key,
    rows,
    group: { name, active: false, missing: 0, genes },
    selected: new Set(genes.map((g) => g.value)),
    composition: rows.map((o) => ({ color: o.color ?? GREY, n: 1 })),
  };
};

// A row of a single-choice gene list (the UMAP's color-by, the expression gradient's gene).
export interface GeneOption {
  key: string;
  label: string;
  active: boolean;
  onSelect: () => void;
  color?: [number, number, number];
  // A cell annotation, drawn with the cells icon instead of a gene swatch.
  annotation?: boolean;
}

// The shown genes under each group they belong to (matched like the Transcripts
// panel: by name, ignoring case), then the rest under "Other genes". Null when
// there are no groups.
export const useGeneSections = <O extends GeneOption>(geneGroups: GeneGroup[], shown: O[]) =>
  React.useMemo(() => {
    if (geneGroups.length === 0) return null;
    const inAGroup = new Set<string>();
    const out = geneGroups.flatMap((group) => {
      const members = new Set(group.genes.map((g) => g.toLowerCase()));
      for (const m of members) inAGroup.add(m);
      const rows = shown.filter((o) => members.has(o.label.toLowerCase()));
      return rows.length > 0 ? [section(groupKey(group), group.name, rows)] : [];
    });
    const other = shown.filter((o) => !inAGroup.has(o.label.toLowerCase()));
    if (other.length > 0) out.push(section(OTHER_GENES, 'Other genes', other));
    return out;
  }, [geneGroups, shown]);

// One choice in the list: a swatch (or the cells icon), the name, a check when chosen.
export const GeneOptionRow = ({
  option: o,
  index: i,
  ariaLabel,
}: {
  option: GeneOption;
  index: number;
  ariaLabel: string;
}) => (
  <ButtonBase
    onClick={o.onSelect}
    aria-pressed={o.active}
    aria-label={ariaLabel}
    sx={{
      width: '100%',
      justifyContent: 'flex-start',
      gap: 0.75,
      minHeight: 28,
      pl: 0.5,
      pr: 0.75,
      borderRadius: '6px',
      textAlign: 'left',
      color: o.active ? 'text.primary' : 'text.secondary',
      backgroundColor: (theme) =>
        o.active ? alpha(theme.palette.primary.main, 0.12) : 'transparent',
      boxShadow: (theme) =>
        o.active ? `inset 0 0 0 1px ${alpha(theme.palette.primary.main, 0.5)}` : 'none',
      transition: 'background-color 150ms, box-shadow 200ms, color 150ms',
      ...enter(slideInLeft, { delay: stagger(i, 24, 6) }),
      '&:hover': {
        color: 'text.primary',
        backgroundColor: (theme) =>
          o.active ? alpha(theme.palette.primary.main, 0.12) : theme.palette.action.hover,
      },
      [TOUCH]: { minHeight: 40 },
    }}
  >
    {o.annotation ? (
      <Icon
        icon="material-symbols-light:scatter-plot-outline"
        width={14}
        height={14}
        style={{ flexShrink: 0 }}
      />
    ) : (
      <Box
        aria-hidden
        sx={{
          flexShrink: 0,
          width: 12,
          height: 12,
          mx: '1px',
          borderRadius: '50%',
          border: '1px solid',
          borderColor: 'rgba(128, 128, 128, 0.5)',
          backgroundColor: `rgb(${(o.color ?? GREY).join(',')})`,
        }}
      />
    )}
    <Typography
      noWrap
      sx={{ fontSize: '0.8125rem', fontWeight: o.active ? 600 : 400, minWidth: 0 }}
    >
      {o.label}
    </Typography>
    {o.active && (
      <Box sx={{ display: 'flex', ml: 'auto', color: 'primary.main' }}>
        <Icon icon="material-symbols-light:check" width={16} height={16} />
      </Box>
    )}
  </ButtonBase>
);

interface UmapMenuProps {
  side: UmapSide | null;
  setSide: (side: UmapSide | null) => void;
  // The UMAP sits above/below the tissue instead of beside it (narrow screens).
  stacked: boolean;
  options: UmapColorOption[];
  // The manifest's gene groups and the user's own (read-only here): the genes are listed under them, as in the Transcripts menu.
  geneGroups: GeneGroup[];
  // Folded or open per group (open until folded); kept by the caller so it outlives this menu.
  groupOpen: Record<string, boolean>;
  setGroupOpen: (action: (prev: Record<string, boolean>) => Record<string, boolean>) => void;
  geneMissing: boolean;
}

// The UMAP sidebar panel: where the plot goes, and what colors it. The position toggle
// (and the gene filter, with many genes) stay put; the color-by list scrolls under them.
export function UmapMenu({
  side,
  setSide,
  stacked,
  options,
  geneGroups,
  groupOpen,
  setGroupOpen,
  geneMissing,
}: UmapMenuProps) {
  const [filter, setFilter] = React.useState('');
  const [listScrolled, setListScrolled] = React.useState(false);

  const annotation = options.find((o) => o.group === 'cells');
  const genes = React.useMemo(() => options.filter((o) => o.group === 'genes'), [options]);
  const query = filter.trim().toLowerCase();
  const shown = React.useMemo(
    () => (query ? genes.filter((o) => o.label.toLowerCase().includes(query)) : genes),
    [genes, query],
  );

  const sections = useGeneSections(geneGroups, shown);
  // Stable, so a folded GeneGroupSection skips re-rendering.
  const toggleGroup = React.useCallback(
    (key: string, open: boolean) => setGroupOpen((prev) => ({ ...prev, [key]: !open })),
    [setGroupOpen],
  );

  // Filtering opens every group, so no match hides in a folded one.
  const isOpen = (key: string) => !!query || (groupOpen[key] ?? true);
  const anyOpen = !!sections?.some((s) => isOpen(s.key));
  const setAllOpen = (open: boolean) =>
    setGroupOpen((prev) => ({
      ...prev,
      ...Object.fromEntries((sections ?? []).map((s) => [s.key, open])),
    }));

  const row = (o: UmapColorOption, i: number, key = o.key) => (
    <GeneOptionRow
      key={key}
      option={{ ...o, annotation: o.group !== 'genes' }}
      index={i}
      ariaLabel={`Color UMAP by ${o.label}`}
    />
  );

  const sideLabel = (s: UmapSide) =>
    stacked ? (s === 'left' ? 'Above' : 'Below') : s === 'left' ? 'Left' : 'Right';

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      <Box
        sx={{
          flexShrink: 0,
          px: 2,
          pt: 2,
          pb: 1,
          borderBottom: '1px solid',
          borderColor: listScrolled ? 'divider' : 'transparent',
          transition: 'border-color 150ms',
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
          <Typography
            variant="caption"
            sx={{ flexShrink: 0, color: 'text.secondary', fontWeight: 600 }}
          >
            Show
          </Typography>
          <ToggleButtonGroup
            exclusive
            size="small"
            value={side ?? 'off'}
            onChange={(_, value) => value && setSide(value === 'off' ? null : value)}
            aria-label="UMAP position"
            sx={segmentedToggleSx}
          >
            <ToggleButton value="off" aria-label="Hide the UMAP">
              Off
            </ToggleButton>
            {(['left', 'right'] as const).map((s) => (
              <ToggleButton
                key={s}
                value={s}
                aria-label={`Show the UMAP ${stacked ? (s === 'left' ? 'above' : 'below') : `on the ${s}`}`}
                sx={{ gap: 0.5 }}
              >
                <Icon
                  icon={
                    stacked
                      ? s === 'left'
                        ? 'material-symbols-light:add-row-above-outline-rounded'
                        : 'material-symbols-light:add-row-below-outline-rounded'
                      : s === 'left'
                        ? 'material-symbols-light:add-column-left-outline'
                        : 'material-symbols-light:add-column-right-outline'
                  }
                  width={15}
                  height={15}
                />
                {sideLabel(s)}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        </Box>

        {side && genes.length > FILTER_AT && (
          <TextField
            size="small"
            fullWidth
            placeholder={`Filter ${genes.length} genes`}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setFilter('')}
            slotProps={{
              htmlInput: { 'aria-label': 'Filter genes' },
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <Icon icon="material-symbols-light:search" width={18} height={18} />
                  </InputAdornment>
                ),
                endAdornment: filter ? (
                  <InputAdornment position="end">
                    <IconButton
                      size="small"
                      aria-label="Clear filter"
                      onClick={() => setFilter('')}
                      sx={{ p: 0.25 }}
                    >
                      <Icon icon="material-symbols-light:close" width={16} height={16} />
                    </IconButton>
                  </InputAdornment>
                ) : null,
              },
            }}
            sx={[annotationFieldSx, { mt: 1.25, '& input': { py: 0.75, fontSize: '0.8125rem' } }]}
          />
        )}
      </Box>

      <Box
        onScroll={(e) => setListScrolled(e.currentTarget.scrollTop > 0)}
        sx={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          scrollbarWidth: 'thin',
          px: 2,
          pt: 0.5,
          pb: 2,
        }}
      >
        {!side ? (
          <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', px: 0.5 }}>
            Pick where to show the UMAP.
          </Typography>
        ) : (
          <>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, px: 0.5, mb: 0.5 }}>
              <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 600 }}>
                Color by
              </Typography>
              <Tooltip
                arrow
                title="The annotation chosen in the Cells menu and the genes chosen in the Transcripts menu. Click one to color the UMAP by it."
              >
                <Box sx={{ display: 'flex', color: 'text.disabled' }}>
                  <Icon icon="material-symbols-light:info-outline" width={15} height={15} />
                </Box>
              </Tooltip>
            </Box>

            {options.length === 0 && (
              <Typography
                variant="caption"
                sx={{ display: 'block', color: 'text.secondary', px: 0.5 }}
              >
                Choose a cell annotation or genes in the Cells and Transcripts menus.
              </Typography>
            )}

            {annotation && <Box sx={{ mb: 1 }}>{row(annotation, 0)}</Box>}

            {genes.length > 0 && (
              <>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, px: 0.5, mb: 0.5 }}>
                  {sections && sections.length > 0 && !query && (
                    <Tooltip title={anyOpen ? 'Collapse all groups' : 'Expand all groups'} arrow>
                      <IconButton
                        size="small"
                        aria-label={anyOpen ? 'Collapse all groups' : 'Expand all groups'}
                        onClick={() => setAllOpen(!anyOpen)}
                        sx={{ p: 0.25, color: 'text.secondary' }}
                      >
                        <Icon
                          icon={
                            anyOpen
                              ? 'material-symbols-light:unfold-less'
                              : 'material-symbols-light:unfold-more'
                          }
                          width={18}
                          height={18}
                        />
                      </IconButton>
                    </Tooltip>
                  )}
                  <Typography
                    variant="caption"
                    sx={{ color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}
                  >
                    {query
                      ? `${shown.length} of ${genes.length} genes`
                      : `${genes.length} ${genes.length === 1 ? 'gene' : 'genes'}`}
                  </Typography>
                </Box>

                {shown.length === 0 && (
                  <Typography
                    variant="caption"
                    sx={{ display: 'block', color: 'text.secondary', px: 0.5 }}
                  >
                    No genes match “{filter.trim()}”.
                  </Typography>
                )}

                {sections
                  ? sections.map(({ key, rows, group, selected, composition }, gi) => {
                      const open = isOpen(key);
                      return (
                        <GeneGroupSection
                          key={key}
                          groupKey={key}
                          group={group}
                          index={gi}
                          selected={selected}
                          open={open}
                          onToggleOpen={toggleGroup}
                          total={0}
                          composition={composition}
                        >
                          {/* A folded group's rows are never mounted, so don't build them. */}
                          {open && rows.map((o, i) => row(o, i, `${key}:${o.key}`))}
                        </GeneGroupSection>
                      );
                    })
                  : shown.map((o, i) => row(o, i))}
              </>
            )}

            {geneMissing && (
              <Alert severity="info" sx={{ mt: 1 }}>
                No per-cell gene expression found for this data set.
              </Alert>
            )}
          </>
        )}
      </Box>
    </Box>
  );
}
