import {
  Alert,
  Autocomplete,
  Box,
  Typography,
  Slider,
  Checkbox,
  Collapse,
  IconButton,
  TextField,
  Tooltip,
} from '@mui/material';
import { Icon as IconifyIcon } from '@iconify/react';

import type { Channel } from '../config/types';
import { MAX_ACTIVE_CHANNELS } from '../config/constants';
import { ColorSwatchPicker } from '../components/ColorSwatchPicker';
import { buildChannelOptions } from '../utils/channelGroups';
import { enter, slideInLeft, stagger } from './motion';

// Setter shape returned by useImageLayer's per-dataset state hook.
type SetState<T> = (action: T | ((prev: T) => T)) => void;

interface ImageLayerMenuProps {
  channels: Channel[];
  activeChannels: number[];
  channelVisibility: Record<number, boolean>;
  setChannelVisibility: SetState<Record<number, boolean>>;
  channelContrast: Record<number, [number, number]>;
  setChannelContrast: SetState<Record<number, [number, number]>>;
  channelColorOverrides: Record<number, [number, number, number]>;
  setChannelColorOverrides: SetState<Record<number, [number, number, number]>>;
  channelGamma: Record<number, number>;
  setChannelGamma: SetState<Record<number, number>>;
  channelControlsExpanded: Record<number, boolean>;
  setChannelControlsExpanded: SetState<Record<number, boolean>>;
  isolatedChannel: number | null;
  maxAlertDismissed: boolean;
  setMaxAlertDismissed: SetState<boolean>;
  addChannels: (channelNumbers: number[]) => void;
  removeChannel: (channelNumber: number) => void;
  toggleIsolate: (channelNumber: number) => void;
}

// ---- Tissue sidebar panel: displayed markers (color, visibility, contrast,
// remove) + an "add marker" picker over the channels available in the data ----
export default function ImageLayerMenu({
  channels,
  activeChannels,
  channelVisibility,
  setChannelVisibility,
  channelContrast,
  setChannelContrast,
  channelColorOverrides,
  setChannelColorOverrides,
  channelGamma,
  setChannelGamma,
  channelControlsExpanded,
  setChannelControlsExpanded,
  isolatedChannel,
  maxAlertDismissed,
  setMaxAlertDismissed,
  addChannels,
  removeChannel,
  toggleIsolate,
}: ImageLayerMenuProps) {
  const byNumber = new Map<number, Channel>(channels.map((ch) => [ch.channel_number, ch]));
  const activeList = activeChannels
    .map((n) => byNumber.get(n))
    .filter((ch): ch is Channel => ch !== undefined);
  // Pickable options: one per channel, except that an RGB triple ("H&E R/G/B")
  // collapses into a single option that adds all of its bands at once. An option
  // drops off the list once every channel it carries is already displayed.
  const activeSet = new Set(activeChannels);
  const available = buildChannelOptions(channels)
    .map((option) => ({ ...option, missing: option.channels.filter((n) => !activeSet.has(n)) }))
    .filter((option) => option.missing.length > 0)
    .sort((a, b) => a.label.localeCompare(b.label));
  const atMax = activeChannels.length >= MAX_ACTIVE_CHANNELS;
  // A multi-channel option needs room for every band it still has to add, so it
  // can be out of reach before the cap itself is hit — disable it rather than let
  // it add a partial (and meaningless) triple.
  const freeSlots = MAX_ACTIVE_CHANNELS - activeChannels.length;

  return (
    <Box sx={{ p: 2, overflowY: 'auto' }}>
      {/* Add marker picker */}
      <Box sx={{ mb: 2 }}>
        {available.length === 0 ? (
          // Every marker in the data is displayed — no dropdown needed. (A
          // disabled Autocomplete hides its placeholder, so show a read-only
          // field with the message as its value instead.)
          <TextField
            size="small"
            fullWidth
            disabled
            label="Markers"
            value={atMax ? 'Maximum markers reached' : 'All available markers are displayed'}
            slotProps={{ inputLabel: { shrink: true } }}
          />
        ) : (
          <Autocomplete
            size="small"
            fullWidth
            disabled={atMax}
            options={available}
            value={null}
            blurOnSelect
            clearOnBlur
            onChange={(_, newValue) => {
              if (newValue) addChannels(newValue.missing);
            }}
            getOptionDisabled={(option) => option.missing.length > freeSlots}
            isOptionEqualToValue={(option, val) => option.label === val.label}
            renderOption={({ key, ...optionProps }, option) => {
              const shortBy = option.missing.length - freeSlots;
              return (
                <Box component="li" key={key} {...optionProps} sx={{ gap: 1 }}>
                  <span>{option.label}</span>
                  {option.channels.length > 1 && (
                    <Typography
                      variant="caption"
                      sx={{ ml: 'auto', opacity: 0.7, whiteSpace: 'nowrap' }}
                    >
                      {shortBy > 0
                        ? `remove ${shortBy} marker${shortBy > 1 ? 's' : ''}`
                        : `${option.channels.length} channels`}
                    </Typography>
                  )}
                </Box>
              );
            }}
            renderInput={(params) => (
              <TextField
                {...params}
                label="Add marker"
                variant="outlined"
                placeholder={atMax ? 'Maximum markers reached' : 'Select a marker to add…'}
              />
            )}
          />
        )}

        {channels.length > MAX_ACTIVE_CHANNELS && (
          <Typography variant="caption" sx={{ display: 'block', mt: 0.5, opacity: 0.7 }}>
            Display up to {MAX_ACTIVE_CHANNELS} markers
          </Typography>
        )}

        {atMax && !maxAlertDismissed && (
          <Alert
            severity="info"
            onClose={() => setMaxAlertDismissed(true)}
            sx={{ mt: 1, fontSize: '0.8125rem' }}
          >
            You're displaying the maximum of {MAX_ACTIVE_CHANNELS} markers. Remove a marker below
            before adding another.
          </Alert>
        )}
      </Box>

      {/* Displayed markers */}
      <Box>
        {activeList.map((channel: Channel, i: number) => {
          const isVisible = channelVisibility[channel.channel_number] ?? true;
          const contrastRange = channelContrast[channel.channel_number] ?? [
            channel.contrast.defaultLower,
            channel.contrast.defaultUpper,
          ];
          const gammaValue = channelGamma[channel.channel_number] ?? 1;
          const isExpanded = channelControlsExpanded[channel.channel_number] ?? false;
          const isIsolated = isolatedChannel === channel.channel_number;

          return (
            <Box
              key={channel.channel_number}
              sx={{ mb: 2, ...enter(slideInLeft, { delay: stagger(i, 40) }) }}
            >
              <Box sx={{ display: 'flex', alignItems: 'center', mb: 0 }}>
                <Tooltip title="Marker visibility">
                  <Checkbox
                    checked={isVisible}
                    onChange={(e) =>
                      setChannelVisibility((prev) => ({
                        ...prev,
                        [channel.channel_number]: e.target.checked,
                      }))
                    }
                    size="small"
                    sx={{ p: 0.25, ml: -0.5, mr: 0.25 }}
                  />
                </Tooltip>

                <ColorSwatchPicker
                  color={channelColorOverrides[channel.channel_number] || channel.color}
                  onColorChange={(newRgb) => {
                    setChannelColorOverrides((prev) => ({
                      ...prev,
                      [channel.channel_number]: newRgb,
                    }));
                  }}
                />

                <Tooltip title={channel.channel_name}>
                  <Typography
                    variant="body1"
                    noWrap
                    sx={{ opacity: 1, flexGrow: 1, minWidth: 0, lineHeight: 1 }}
                  >
                    {channel.channel_name}
                  </Typography>
                </Tooltip>

                <Tooltip title={isIsolated ? 'Show all markers' : 'Isolate marker'}>
                  <IconButton
                    size="small"
                    aria-label={isIsolated ? `Show all markers` : `Isolate ${channel.channel_name}`}
                    aria-pressed={isIsolated}
                    onClick={() => toggleIsolate(channel.channel_number)}
                    sx={{
                      color: 'text.primary',
                      ...(isIsolated ? { bgcolor: 'action.selected' } : {}),
                    }}
                  >
                    <IconifyIcon
                      icon="material-symbols-light:highlight-outline"
                      width={20}
                      height={20}
                    />
                  </IconButton>
                </Tooltip>

                <Tooltip title="Adjust contrast & gamma">
                  <IconButton
                    size="small"
                    aria-label={`Adjust contrast and gamma for ${channel.channel_name}`}
                    aria-expanded={isExpanded}
                    onClick={() =>
                      setChannelControlsExpanded((prev) => ({
                        ...prev,
                        [channel.channel_number]: !isExpanded,
                      }))
                    }
                    sx={{
                      color: 'text.primary',
                      ...(isExpanded ? { bgcolor: 'action.selected' } : {}),
                    }}
                  >
                    <IconifyIcon
                      icon="material-symbols-light:tune-rounded"
                      width={20}
                      height={20}
                    />
                  </IconButton>
                </Tooltip>

                <Tooltip title="Remove marker">
                  <IconButton
                    size="small"
                    aria-label={`Remove ${channel.channel_name}`}
                    onClick={() => removeChannel(channel.channel_number)}
                  >
                    <IconifyIcon icon="material-symbols-light:close" width={20} height={20} />
                  </IconButton>
                </Tooltip>
              </Box>

              <Collapse
                orientation="vertical"
                in={isExpanded}
                timeout={{ enter: 300, exit: 180 }}
                unmountOnExit
              >
                <Box
                  sx={{
                    mt: 1,
                    px: 1.5,
                    py: 1,
                    borderRadius: 1,
                    border: '1px solid',
                    borderColor: 'divider',
                    // very slightly lighter than the sidebar background
                    bgcolor: (theme) =>
                      theme.palette.mode === 'dark' ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.02)',
                  }}
                >
                  <Box sx={{ display: 'flex', alignItems: 'center', mb: 0.5 }}>
                    <Typography variant="body2" sx={{ mr: 2, whiteSpace: 'nowrap' }}>
                      Contrast limits:
                    </Typography>
                    <Slider
                      value={contrastRange}
                      onChange={(_event, value) => {
                        setChannelContrast((prev) => ({
                          ...prev,
                          [channel.channel_number]: value as [number, number],
                        }));
                      }}
                      valueLabelDisplay="auto"
                      min={1}
                      max={channel.contrast.max}
                      sx={{ flexGrow: 1 }}
                    />
                  </Box>

                  <Box sx={{ display: 'flex', alignItems: 'center', mb: 0.5 }}>
                    <Typography variant="body2" sx={{ mr: 2, whiteSpace: 'nowrap' }}>
                      Gamma correction:
                    </Typography>
                    <Slider
                      value={gammaValue}
                      onChange={(_event, value) => {
                        setChannelGamma((prev) => ({
                          ...prev,
                          [channel.channel_number]: value as number,
                        }));
                      }}
                      valueLabelDisplay="auto"
                      min={0.1}
                      max={5}
                      step={0.1}
                      sx={{ flexGrow: 1 }}
                    />
                  </Box>
                </Box>
              </Collapse>
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}
