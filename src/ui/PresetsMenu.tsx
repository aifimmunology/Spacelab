import * as React from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  FormControlLabel,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { Icon } from '@iconify/react';

import { MAX_PRESET_NAME, type Preset, findPresetByName } from '../utils/presets';
import { annotationFieldSx } from './dropdownStyle';
import { ClearAllPresets, PresetCard } from './PresetCard';

const SAVED_MESSAGE_MS = 4000;

// The Presets panel in the tissue viewer: save the current settings under a name,
// then apply or delete saved presets.
export default function PresetsMenu({
  presets,
  onSave,
  onApply,
  onDelete,
  onClear,
}: {
  presets: Preset[];
  // Returns why nothing was saved, or undefined on success.
  onSave: (name: string, includeContrast: boolean) => string | undefined;
  onApply: (preset: Preset) => void;
  onDelete: (id: string) => void;
  onClear: (ids: string[]) => void;
}) {
  const [name, setName] = React.useState('');
  const [includeContrast, setIncludeContrast] = React.useState(true);
  const [message, setMessage] = React.useState<{ ok: boolean; text: string } | null>(null);
  const [listScrolled, setListScrolled] = React.useState(false);

  React.useEffect(() => {
    if (!message?.ok) return;
    const timer = window.setTimeout(() => setMessage(null), SAVED_MESSAGE_MS);
    return () => window.clearTimeout(timer);
  }, [message]);

  const trimmed = name.trim();
  const existing = trimmed ? findPresetByName(presets, trimmed) : undefined;

  const save = () => {
    const error = onSave(trimmed, includeContrast);
    if (error) {
      setMessage({ ok: false, text: error });
      return;
    }
    setMessage({ ok: true, text: `${existing ? 'Updated' : 'Saved'} “${trimmed}”.` });
    setName('');
  };

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      <Box
        component="form"
        onSubmit={(e: React.FormEvent) => {
          e.preventDefault();
          if (trimmed) save();
        }}
        sx={{
          flexShrink: 0,
          px: 2,
          pt: 2,
          pb: 1.5,
          display: 'flex',
          flexDirection: 'column',
          gap: 1,
          borderBottom: '1px solid',
          borderColor: listScrolled ? 'divider' : 'transparent',
          transition: 'border-color 150ms',
        }}
      >
        <TextField
          size="small"
          fullWidth
          label="Preset name"
          placeholder="e.g. Immune markers"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (message && !message.ok) setMessage(null);
          }}
          slotProps={{ htmlInput: { maxLength: MAX_PRESET_NAME } }}
          sx={annotationFieldSx}
        />
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <FormControlLabel
            sx={{ mr: 0 }}
            control={
              <Checkbox
                size="small"
                checked={includeContrast}
                onChange={(e) => setIncludeContrast(e.target.checked)}
              />
            }
            label={
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <Typography variant="body2">Include contrast limits</Typography>
                <Tooltip
                  arrow
                  title="Image layer contrast limits are absolute intensities and may not be ideal for other tissues. Disable this to let the app determine the best contrast limits for each tissue."
                >
                  <Box sx={{ display: 'flex', color: 'text.secondary' }}>
                    <Icon icon="material-symbols-light:info-outline" width={16} height={16} />
                  </Box>
                </Tooltip>
              </Box>
            }
          />
        </Box>
        <Button
          type="submit"
          variant="contained"
          disableElevation
          disabled={!trimmed}
          startIcon={
            <Icon
              icon="material-symbols-light:library-add-outline-rounded"
              width={20}
              height={20}
            />
          }
          sx={{ borderRadius: '10px', textTransform: 'none' }}
        >
          {existing ? `Replace “${existing.name}”` : 'Save current settings'}
        </Button>
        {message && (
          <Alert
            severity={message.ok ? 'success' : 'error'}
            onClose={() => setMessage(null)}
            sx={{ py: 0 }}
          >
            {message.text}
          </Alert>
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
          pt: 0.75,
          pb: 2,
        }}
      >
        {presets.length === 0 ? (
          <Box
            sx={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              textAlign: 'center',
              py: 4,
              px: 2,
              opacity: 0.6,
            }}
          >
            <Icon
              icon="material-symbols-light:library-add-outline-rounded"
              width={40}
              height={40}
            />
            <Typography variant="body2" sx={{ mt: 1 }}>
              Save the markers, cell annotation, genes and layers you've set up, then apply them to
              any tissue
            </Typography>
          </Box>
        ) : (
          <>
            <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1, px: 0.5, mb: 0.75 }}>
              <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                {presets.length} {presets.length === 1 ? 'preset' : 'presets'} · applying one
                reloads the tissue
              </Typography>
              <ClearAllPresets presets={presets} onClear={onClear} />
            </Box>
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
              {presets.map((p) => (
                <PresetCard key={p.id} preset={p} onApply={onApply} onDelete={onDelete} />
              ))}
            </Box>
          </>
        )}
      </Box>
    </Box>
  );
}
