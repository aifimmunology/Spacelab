import * as React from 'react';
import { Box, Button, IconButton, Link, Tooltip, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { Icon } from '@iconify/react';

import { type Preset, presetSummary } from '../utils/presets';
import { TOUCH } from './touch';

// Genes listed on a card before "+N more".
const GENES_SHOWN = 5;

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

// One data layer's line: its icon and name, then what the preset sets.
function Row({ icon, label, children }: { icon: string; label: string; children: string }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.75, minWidth: 0 }}>
      <Box sx={{ display: 'flex', color: 'text.secondary', mt: '1px', flexShrink: 0 }}>
        <Icon icon={icon} width={16} height={16} aria-hidden />
      </Box>
      <Typography variant="caption" sx={{ minWidth: 0 }}>
        <Box component="span" sx={{ color: 'text.secondary', fontWeight: 600 }}>
          {label}:{' '}
        </Box>
        <Box
          component="span"
          sx={{ color: children === 'None' ? 'text.disabled' : 'text.primary' }}
        >
          {children}
        </Box>
      </Typography>
    </Box>
  );
}

// "Clear all", after a confirm: deletes the presets listed, not ones another tab
// saved since.
export function ClearAllPresets({
  presets,
  onClear,
}: {
  presets: Preset[];
  onClear: (ids: string[]) => void;
}) {
  return (
    <Link
      component="button"
      variant="caption"
      onClick={() => {
        const n = presets.length === 1 ? 'the preset' : `all ${presets.length} presets`;
        if (window.confirm(`Delete ${n}? This can't be undone.`)) {
          onClear(presets.map((p) => p.id));
        }
      }}
      sx={{ ml: 'auto', flexShrink: 0, [TOUCH]: { py: 1 } }}
    >
      Clear all
    </Link>
  );
}

// One saved preset: its name, what it sets, and its actions. `onApply` is only
// given in the tissue viewer; the gallery lists presets to review and delete.
export const PresetCard = React.memo(function PresetCard({
  preset,
  onApply,
  onDelete,
  raised = false,
}: {
  preset: Preset;
  onApply?: (preset: Preset) => void;
  onDelete: (id: string) => void;
  // White in light mode, for a grey page (the gallery) where a faint fill is muddy.
  raised?: boolean;
}) {
  const { channels, annotation, genes, view, contrast, umap } = presetSummary(preset);
  // The list is capped and the row wraps (never truncates), so the view mode at the
  // end always shows; a no-break space keeps it with the last gene.
  const genesText =
    genes.length === 0
      ? 'None'
      : `${
          genes.length > GENES_SHOWN
            ? `${genes.slice(0, GENES_SHOWN).join(', ')} +${genes.length - GENES_SHOWN} more`
            : genes.join(', ')
        }${view ? ` (${view})` : ''}`;
  return (
    <Box
      sx={(theme) => {
        const white = raised && theme.palette.mode === 'light';
        const fill = (a: number) =>
          white ? theme.palette.background.paper : alpha(theme.palette.text.primary, a);
        return {
          p: 1.5,
          borderRadius: '12px',
          backgroundColor: fill(0.03),
          boxShadow: `inset 0 0 0 1px ${alpha(theme.palette.text.primary, 0.08)}`,
          transition: 'background-color 150ms, box-shadow 150ms',
          '&:hover': {
            backgroundColor: fill(0.05),
            boxShadow: `inset 0 0 0 1px ${alpha(theme.palette.text.primary, 0.14)}`,
          },
          // The delete button stays quiet until the card is pointed at (always shown
          // on touch, where there is no hover).
          '& .preset-delete': { opacity: 0.5, transition: 'opacity 150ms' },
          '&:hover .preset-delete, & .preset-delete:focus-visible': { opacity: 1 },
          [TOUCH]: { '& .preset-delete': { opacity: 1 } },
        };
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography
            variant="body2"
            sx={{ fontWeight: 600, lineHeight: 1.3, wordBreak: 'break-word' }}
          >
            {preset.name}
          </Typography>
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            {dateFormat.format(preset.savedAt)}
          </Typography>
        </Box>
        {onApply && (
          <Tooltip title="Reload this tissue with these settings" arrow>
            <Button
              size="small"
              variant="outlined"
              onClick={() => onApply(preset)}
              sx={{
                flexShrink: 0,
                minWidth: 0,
                px: 1.25,
                py: 0.25,
                borderRadius: '8px',
                textTransform: 'none',
              }}
            >
              Apply
            </Button>
          </Tooltip>
        )}
        <Tooltip title="Delete this preset" arrow>
          <IconButton
            className="preset-delete"
            size="small"
            aria-label={`Delete preset ${preset.name}`}
            onClick={() => onDelete(preset.id)}
            sx={{ p: 0.5, mr: -0.5, color: 'text.secondary' }}
          >
            <Icon icon="material-symbols-light:delete-outline" width={20} height={20} />
          </IconButton>
        </Tooltip>
      </Box>

      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, mt: 1.25 }}>
        <Row icon="material-symbols-light:image-outline" label="Image">
          {channels.length
            ? `${channels.join(', ')}${contrast ? ' · contrast limits' : ''}`
            : 'None'}
        </Row>
        <Row icon="material-symbols-light:scatter-plot-outline" label="Cells">
          {annotation ?? 'None'}
        </Row>
        <Row icon="material-symbols-light:genetics" label="Genes">
          {genesText}
        </Row>
        {umap && (
          <Row icon="material-symbols-light:bubble-chart-outline" label="UMAP">
            {`${umap.side === 'left' ? 'Left' : 'Right'} · colored by ${umap.gene ?? 'annotation'}`}
          </Row>
        )}
      </Box>
    </Box>
  );
});
