import * as React from 'react';
import { Box, Button, IconButton, Link, Tooltip, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { Icon } from '@iconify/react';

import { type Preset, presetSummary } from '../utils/presets';
import { TOUCH } from './touch';

// Genes listed on a card before "+N more".
const GENES_SHOWN = 5;

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

function Row({ icon, label, children }: { icon: string; label: string; children: string }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.75, minWidth: 0 }}>
      <Tooltip title={label} placement="left" arrow>
        <Box sx={{ display: 'flex', color: 'text.secondary', mt: '1px', flexShrink: 0 }}>
          <Icon icon={icon} width={16} height={16} aria-label={label} />
        </Box>
      </Tooltip>
      <Typography
        variant="caption"
        sx={{ minWidth: 0, color: children === 'None' ? 'text.disabled' : 'text.primary' }}
      >
        {children}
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
}: {
  preset: Preset;
  onApply?: (preset: Preset) => void;
  onDelete: (id: string) => void;
}) {
  const { channels, annotation, genes, view, contrast } = presetSummary(preset);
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
      sx={(theme) => ({
        p: 1.5,
        borderRadius: '12px',
        backgroundColor: alpha(theme.palette.text.primary, 0.04),
        boxShadow: `inset 0 0 0 1px ${alpha(theme.palette.text.primary, 0.08)}`,
      })}
    >
      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="body2" sx={{ fontWeight: 600, wordBreak: 'break-word' }}>
            {preset.name}
          </Typography>
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            {dateFormat.format(preset.savedAt)}
          </Typography>
        </Box>
        <Tooltip title="Delete this preset" arrow>
          <IconButton
            size="small"
            aria-label={`Delete preset ${preset.name}`}
            onClick={() => onDelete(preset.id)}
            sx={{ p: 0.5, mt: -0.5, mr: -0.5, color: 'text.secondary' }}
          >
            <Icon icon="material-symbols-light:delete-outline" width={20} height={20} />
          </IconButton>
        </Tooltip>
      </Box>

      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, mt: 1 }}>
        <Row icon="material-symbols-light:image-outline" label="Image channels">
          {channels.length
            ? `${channels.join(', ')}${contrast ? ' · with contrast limits' : ''}`
            : 'None'}
        </Row>
        <Row icon="material-symbols-light:scatter-plot-outline" label="Cell annotation">
          {annotation ?? 'None'}
        </Row>
        <Row icon="material-symbols-light:genetics" label="Genes">
          {genesText}
        </Row>
      </Box>

      {onApply && (
        <Button
          size="small"
          variant="outlined"
          fullWidth
          onClick={() => onApply(preset)}
          sx={{ mt: 1.5, borderRadius: '8px', textTransform: 'none' }}
        >
          Apply to this tissue
        </Button>
      )}
    </Box>
  );
});
