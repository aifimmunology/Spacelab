import * as React from 'react';
import {
  Box,
  Button,
  Checkbox,
  FormControlLabel,
  InputAdornment,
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
// then apply or delete saved presets. The save form and the list's header stay in
// view; only the presets scroll.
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
    setMessage({ ok: true, text: `${existing ? 'Replaced' : 'Saved'} “${trimmed}”` });
    setName('');
  };

  // Under the field: a save's outcome, else a heads-up that this name is taken.
  const note = message
    ? {
        icon: message.ok
          ? 'material-symbols-light:check-circle-outline-rounded'
          : 'material-symbols-light:error-outline-rounded',
        color: message.ok ? 'success.main' : 'error.main',
        text: message.text,
      }
    : existing
      ? {
          icon: 'material-symbols-light:info-outline',
          color: 'text.secondary',
          text: `Saving replaces “${existing.name}”`,
        }
      : null;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      <Box
        component="form"
        onSubmit={(e: React.FormEvent) => {
          e.preventDefault();
          if (trimmed) save();
        }}
        sx={{ flexShrink: 0, px: 2, pt: 2, pb: 1, display: 'flex', flexDirection: 'column' }}
      >
        <TextField
          size="small"
          fullWidth
          label="Save current settings"
          placeholder="e.g. Immune markers"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            // Typing starts a new save: the last outcome would hide the replace warning.
            if (message) setMessage(null);
          }}
          slotProps={{
            inputLabel: { shrink: true },
            htmlInput: { maxLength: MAX_PRESET_NAME, 'aria-label': 'Preset name' },
            input: {
              endAdornment: (
                <InputAdornment position="end" sx={{ mr: -0.75 }}>
                  <Button
                    type="submit"
                    size="small"
                    variant="contained"
                    disableElevation
                    disabled={!trimmed}
                    sx={{ minWidth: 0, px: 1.5, borderRadius: '8px', textTransform: 'none' }}
                  >
                    {existing ? 'Replace' : 'Save'}
                  </Button>
                </InputAdornment>
              ),
            },
          }}
          sx={annotationFieldSx}
        />

        <FormControlLabel
          sx={{ mt: 0.5, mr: 0, alignSelf: 'flex-start' }}
          control={
            <Checkbox
              size="small"
              checked={includeContrast}
              onChange={(e) => setIncludeContrast(e.target.checked)}
            />
          }
          label={
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                Include contrast limits
              </Typography>
              <Tooltip
                arrow
                title="Image layer contrast limits are absolute intensities and may not be ideal for other tissues. Disable this to let the app determine the best contrast limits for each tissue."
              >
                <Box sx={{ display: 'flex', color: 'text.disabled' }}>
                  <Icon icon="material-symbols-light:info-outline" width={15} height={15} />
                </Box>
              </Tooltip>
            </Box>
          }
        />

        {note && (
          <Box
            role={message ? 'status' : undefined}
            sx={{ display: 'flex', alignItems: 'center', gap: 0.5, color: note.color, px: 0.5 }}
          >
            <Icon icon={note.icon} width={15} height={15} />
            <Typography variant="caption">{note.text}</Typography>
          </Box>
        )}
      </Box>

      {presets.length > 0 && (
        <Box
          sx={{
            flexShrink: 0,
            display: 'flex',
            alignItems: 'baseline',
            gap: 0.75,
            px: 2.5,
            pt: 1,
            pb: 0.75,
            borderBottom: '1px solid',
            borderColor: listScrolled ? 'divider' : 'transparent',
            transition: 'border-color 150ms',
          }}
        >
          <Typography variant="caption" sx={{ fontWeight: 600 }}>
            {presets.length} {presets.length === 1 ? 'preset' : 'presets'}
          </Typography>
          <Typography variant="caption" noWrap sx={{ color: 'text.secondary', minWidth: 0 }}>
            · Applying one reloads the tissue
          </Typography>
          <ClearAllPresets presets={presets} onClear={onClear} />
        </Box>
      )}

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
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            {presets.map((p) => (
              <PresetCard key={p.id} preset={p} onApply={onApply} onDelete={onDelete} />
            ))}
          </Box>
        )}
      </Box>
    </Box>
  );
}
