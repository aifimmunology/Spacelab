import {
  Alert,
  Autocomplete,
  Box,
  Link,
  Typography,
  Slider,
  Checkbox,
  Collapse,
  IconButton,
  TextField,
  Tooltip,
} from '@mui/material';
import { Icon as IconifyIcon } from '@iconify/react';
import { useLayoutEffect, useRef, useState } from 'react';

import type { Channel } from '../config/types';
import { MAX_ACTIVE_CHANNELS } from '../config/constants';
import { ColorSwatchPicker } from '../components/ColorSwatchPicker';
import ChannelHistogram from '../components/ChannelHistogram';
import { buildChannelOptions } from '../utils/channelGroups';
import { enter, slideInLeft, stagger } from './motion';
import { TOUCH } from './touch';
import {
  annotationFieldSx,
  annotationPopupSlotProps,
  dropdownInputSlotProps,
} from './dropdownStyle';

// Setter shape returned by useImageLayer's per-dataset state hook.
type SetState<T> = (action: T | ((prev: T) => T)) => void;

// Lower bound of every contrast slider.
const CONTRAST_MIN = 1;

// Computed default windows can be fractional (18767.571); show at most ~5
// significant digits so the value fits the field. Only display is rounded.
const formatLimit = (v: number) => (Math.abs(v) >= 1e4 ? Math.round(v) : Number(v.toPrecision(5)));

// Number field beside the contrast slider. Edits are held as a draft and applied
// on Enter or blur, so typing "1500" doesn't move the limit through 1, 15, 150.
function LimitInput({
  value,
  min,
  max,
  label,
  area,
  onCommit,
}: {
  value: number;
  min: number;
  max: number;
  label: string;
  area: string;
  onCommit: (v: number) => void;
}) {
  // The edit remembers the value it was typed against. Dragging the slider doesn't
  // blur this field (MUI's slider prevents the focus change), so once the limit
  // moves from elsewhere the edit is dropped rather than shown, or applied on blur
  // over the slider's value.
  const [edit, setEdit] = useState<{ text: string; base: number } | null>(null);
  const draft = edit && edit.base === value ? edit.text : null;
  const commit = () => {
    const v = Number(draft);
    if (draft !== null && draft.trim() !== '' && Number.isFinite(v)) {
      onCommit(Math.min(max, Math.max(min, v)));
    }
    setEdit(null);
  };
  return (
    <TextField
      size="small"
      type="number"
      value={draft ?? formatLimit(value)}
      onChange={(e) => setEdit({ text: e.target.value, base: value })}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        else if (e.key === 'Escape') setEdit(null);
      }}
      slotProps={{ htmlInput: { min, max, 'aria-label': label } }}
      sx={{
        gridArea: area,
        width: 64,
        '& .MuiInputBase-input': {
          px: 0.75,
          py: 0.5,
          fontSize: '0.75rem',
          textAlign: 'center',
          MozAppearance: 'textfield',
        },
        '& input::-webkit-outer-spin-button, & input::-webkit-inner-spin-button': {
          WebkitAppearance: 'none',
          margin: 0,
        },
      }}
    />
  );
}

// Background of a marker's contrast/gamma panel: very slightly lighter than the sidebar.
const panelFill = (mode: string) =>
  mode === 'dark' ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.02)';

type OutlineGeometry = {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  a: number;
  b: number;
  t: number;
};

// An element's box relative to `container` (one of its offset parents) in layout
// pixels. Unlike getBoundingClientRect this ignores transforms, so a measure
// taken mid-animation (the panel's scale-in entrance, a button's press squish)
// isn't left stuck slightly off once the animation ends without a resize.
function layoutRect(el: HTMLElement, container: HTMLElement) {
  let left = 0;
  let top = 0;
  for (
    let e: HTMLElement | null = el;
    e && e !== container;
    e = e.offsetParent as HTMLElement | null
  ) {
    left += e.offsetLeft;
    top += e.offsetTop;
  }
  return { left, top, right: left + el.offsetWidth, bottom: top + el.offsetHeight };
}

// One outline around a marker's open settings panel and the button that opened
// it, rising from the panel's top edge as a tab around the button. Drawn as an
// SVG path because the sidebar is translucent, so an opaque tab can't simply
// cover part of the panel's border. It sits in the marker's box, outside the
// Collapse (which would clip the tab while animating), and re-measures whenever
// that box resizes, which follows the Collapse open and shut frame by frame.
function TabOutline() {
  const ref = useRef<SVGSVGElement>(null);
  const [geo, setGeo] = useState<OutlineGeometry | null>(null);

  useLayoutEffect(() => {
    const box = ref.current?.parentElement;
    if (!box) return;
    const measure = () => {
      const panel = box.querySelector<HTMLElement>('[data-outline-panel]');
      const anchor = box.querySelector<HTMLElement>('[data-outline-anchor]');
      if (!panel || !anchor) {
        setGeo(null);
        return;
      }
      // While the Collapse animates, only its visible part of the panel is outlined.
      // Fully shut, it clears here: the unmount that follows doesn't resize the box.
      const clip = panel.closest<HTMLElement>('.MuiCollapse-root');
      if (clip && clip.offsetHeight < 1) {
        setGeo(null);
        return;
      }
      const p = layoutRect(panel, box);
      const btn = layoutRect(anchor, box);
      const visibleBottom = clip ? Math.min(p.bottom, layoutRect(clip, box).bottom) : p.bottom;
      const px = (v: number) => Math.round(v) + 0.5; // crisp 1px stroke
      const y0 = px(p.top);
      const next = {
        x0: px(p.left),
        x1: px(p.right) - 1,
        y0,
        y1: Math.max(px(visibleBottom) - 1, y0 + 16),
        a: px(btn.left) - 2,
        b: px(btn.right) + 1,
        t: px(btn.top) - 2,
      };
      setGeo((prev) =>
        prev && (Object.keys(next) as (keyof OutlineGeometry)[]).every((k) => prev[k] === next[k])
          ? prev
          : next,
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    return () => ro.disconnect();
  }, []);

  let d = '';
  if (geo) {
    const { x0, x1, y0, y1, a, b, t } = geo;
    const r = 8; // corners, matching the theme's border radius
    const f = 5; // fillets where the tab meets the panel's top edge
    d =
      `M${x0} ${y0 + r}A${r} ${r} 0 0 1 ${x0 + r} ${y0}L${a - f} ${y0}` +
      `A${f} ${f} 0 0 0 ${a} ${y0 - f}L${a} ${t + r}A${r} ${r} 0 0 1 ${a + r} ${t}` +
      `L${b - r} ${t}A${r} ${r} 0 0 1 ${b} ${t + r}L${b} ${y0 - f}A${f} ${f} 0 0 0 ${b + f} ${y0}` +
      `L${x1 - r} ${y0}A${r} ${r} 0 0 1 ${x1} ${y0 + r}L${x1} ${y1 - r}A${r} ${r} 0 0 1 ${x1 - r} ${y1}` +
      `L${x0 + r} ${y1}A${r} ${r} 0 0 1 ${x0} ${y1 - r}Z`;
  }

  return (
    <Box
      component="svg"
      ref={ref}
      aria-hidden="true"
      sx={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        overflow: 'visible',
        pointerEvents: 'none',
        // Behind the marker's row and panel; the marker's box isolates the stacking.
        zIndex: -1,
      }}
    >
      {d && (
        <Box
          component="path"
          d={d}
          sx={(theme) => ({
            fill: panelFill(theme.palette.mode),
            stroke: theme.palette.divider,
            strokeWidth: 1,
          })}
        />
      )}
    </Box>
  );
}

interface ImageLayerMenuProps {
  channels: Channel[];
  // Manifest `channelGroups`: named sets of channel labels offered as one picker option.
  channelGroups?: Record<string, string[]>;
  // Pyramid levels of the loaded image (finest first), for the intensity histograms.
  imageLevels: any[] | null;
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
  clearChannels: () => void;
  toggleIsolate: (channelNumber: number) => void;
}

// ---- Tissue sidebar panel: displayed markers (color, visibility, contrast,
// remove) + an "add marker" picker over the channels available in the data ----
export default function ImageLayerMenu({
  channels,
  channelGroups,
  imageLevels,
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
  clearChannels,
  toggleIsolate,
}: ImageLayerMenuProps) {
  const byNumber = new Map<number, Channel>(channels.map((ch) => [ch.channel_number, ch]));
  const activeList = activeChannels
    .map((n) => byNumber.get(n))
    .filter((ch): ch is Channel => ch !== undefined);
  // Pickable options: one per channel, except that a manifest channel group or an RGB
  // triple ("H&E R/G/B") collapses into a single option that adds all of its bands at once. An option
  // drops off the list once every channel it carries is already displayed.
  const activeSet = new Set(activeChannels);
  const available = buildChannelOptions(channels, channelGroups)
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
            label="Channels"
            value={atMax ? 'Maximum channels reached' : 'All available channels are displayed'}
            slotProps={{ inputLabel: { shrink: true } }}
            sx={annotationFieldSx}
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
            sx={annotationFieldSx}
            slotProps={annotationPopupSlotProps}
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
                        ? `remove ${shortBy} channel${shortBy > 1 ? 's' : ''}`
                        : `${option.channels.length} channels`}
                    </Typography>
                  )}
                </Box>
              );
            }}
            renderInput={(params) => (
              <TextField
                {...params}
                label="Add channel"
                variant="outlined"
                placeholder={atMax ? 'Maximum channels reached' : 'Select a channel to add…'}
                slotProps={dropdownInputSlotProps(params, 'material-symbols-light:blur-on')}
              />
            )}
          />
        )}

        {channels.length > MAX_ACTIVE_CHANNELS && (
          <Typography variant="caption" sx={{ display: 'block', mt: 0.5, opacity: 0.7 }}>
            Display up to {MAX_ACTIVE_CHANNELS} channels
          </Typography>
        )}

        {atMax && !maxAlertDismissed && (
          <Alert
            severity="info"
            onClose={() => setMaxAlertDismissed(true)}
            sx={{ mt: 1, fontSize: '0.8125rem' }}
          >
            You're displaying the maximum of {MAX_ACTIVE_CHANNELS} channels. Remove a channel below
            before adding another.
          </Alert>
        )}
      </Box>

      {/* Displayed markers */}
      <Box>
        {activeList.length > 0 && (
          <Box sx={{ display: 'flex', justifyContent: 'flex-end', mb: 0.5 }}>
            <Link
              component="button"
              variant="caption"
              onClick={clearChannels}
              sx={{ [TOUCH]: { py: 1 } }}
            >
              Clear all
            </Link>
          </Box>
        )}
        {activeList.map((channel: Channel, i: number) => {
          const isVisible = channelVisibility[channel.channel_number] ?? true;
          const contrastRange = channelContrast[channel.channel_number] ?? [
            channel.contrast.defaultLower,
            channel.contrast.defaultUpper,
          ];
          const gammaValue = channelGamma[channel.channel_number] ?? 1;
          const isExpanded = channelControlsExpanded[channel.channel_number] ?? false;
          const isIsolated = isolatedChannel === channel.channel_number;
          // Widened to hold a stored limit outside the default range (a 0 lower
          // default, a shared view), which the slider would otherwise pin to its
          // end while the number field shows the real value.
          const sliderMin = Math.min(CONTRAST_MIN, contrastRange[0]);
          const sliderMax = Math.max(channel.contrast.max, contrastRange[1]);
          const setContrast = (range: [number, number]) =>
            setChannelContrast((prev) => ({ ...prev, [channel.channel_number]: range }));

          return (
            <Box
              key={channel.channel_number}
              sx={{
                mb: 2,
                position: 'relative',
                isolation: 'isolate',
                ...enter(slideInLeft, { delay: stagger(i, 40) }),
              }}
            >
              <TabOutline />
              <Box sx={{ display: 'flex', alignItems: 'center', mb: 0 }}>
                <Tooltip title="Channel visibility">
                  <Checkbox
                    checked={isVisible}
                    onChange={(e) =>
                      setChannelVisibility((prev) => ({
                        ...prev,
                        [channel.channel_number]: e.target.checked,
                      }))
                    }
                    size="small"
                    sx={{ p: 0.25, ml: -0.5, mr: 0.25, [TOUCH]: { px: 0.375, py: 0.75, ml: -0.5 } }}
                  />
                </Tooltip>

                <Box sx={{ display: 'flex', ml: 0.5, mr: 1 }}>
                  <ColorSwatchPicker
                    compact
                    label={`Change ${channel.channel_name} color`}
                    color={channelColorOverrides[channel.channel_number] || channel.color}
                    onColorChange={(newRgb) => {
                      setChannelColorOverrides((prev) => ({
                        ...prev,
                        [channel.channel_number]: newRgb,
                      }));
                    }}
                  />
                </Box>

                <Tooltip title={channel.channel_name}>
                  <Typography
                    variant="body1"
                    noWrap
                    sx={{ opacity: 1, flexGrow: 1, minWidth: 0, lineHeight: 1 }}
                  >
                    {channel.channel_name}
                  </Typography>
                </Tooltip>

                <Tooltip title={isIsolated ? 'Show all channels' : 'Isolate channel'}>
                  <IconButton
                    size="small"
                    aria-label={
                      isIsolated ? `Show all channels` : `Isolate ${channel.channel_name}`
                    }
                    aria-pressed={isIsolated}
                    onClick={() => toggleIsolate(channel.channel_number)}
                    sx={{
                      color: 'text.primary',
                      [TOUCH]: { px: 0.5, py: 1 },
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
                    data-outline-anchor
                    onClick={() =>
                      setChannelControlsExpanded((prev) => ({
                        ...prev,
                        [channel.channel_number]: !isExpanded,
                      }))
                    }
                    // Open state is shown by the panel's outline tracing around it.
                    sx={{ color: 'text.primary', [TOUCH]: { px: 0.5, py: 1 } }}
                  >
                    <IconifyIcon
                      icon="material-symbols-light:tune-rounded"
                      width={20}
                      height={20}
                    />
                  </IconButton>
                </Tooltip>

                <Tooltip title="Remove channel">
                  <IconButton
                    size="small"
                    aria-label={`Remove ${channel.channel_name}`}
                    onClick={() => removeChannel(channel.channel_number)}
                    sx={{ [TOUCH]: { px: 0.5, py: 1 } }}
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
                {/* Outline and background are drawn by TabOutline. */}
                <Box data-outline-panel sx={{ mt: 1, px: 1.5, py: 1 }}>
                  <Typography variant="body2" sx={{ whiteSpace: 'nowrap' }}>
                    Contrast limits:
                  </Typography>
                  {/* The histogram shares the slider's column so its bins sit over the track. */}
                  <Box
                    sx={{
                      display: 'grid',
                      gridTemplateColumns: 'auto 1fr auto',
                      gridTemplateAreas: '". hist ." "lo slider hi"',
                      columnGap: 1.5,
                      alignItems: 'center',
                      mb: 0.5,
                    }}
                  >
                    <Box sx={{ gridArea: 'hist', mt: 0.5 }}>
                      <ChannelHistogram
                        levels={imageLevels}
                        channel={channel.channel_number}
                        min={sliderMin}
                        max={sliderMax}
                        range={contrastRange}
                        color={channelColorOverrides[channel.channel_number] || channel.color}
                      />
                    </Box>
                    <LimitInput
                      value={contrastRange[0]}
                      min={sliderMin}
                      max={contrastRange[1]}
                      label={`Lower contrast limit for ${channel.channel_name}`}
                      area="lo"
                      onCommit={(v) => setContrast([v, contrastRange[1]])}
                    />
                    <Slider
                      value={contrastRange}
                      onChange={(_event, value) => setContrast(value as [number, number])}
                      valueLabelDisplay="auto"
                      valueLabelFormat={formatLimit}
                      min={sliderMin}
                      max={sliderMax}
                      sx={{
                        gridArea: 'slider',
                        py: 1.25,
                        // Value label below the thumb, so it doesn't cover the histogram.
                        // Lifted over the gamma slider (later in the DOM, so painted on top)
                        // only while the label shows; otherwise gamma's own label, which
                        // pops up into this row, would render behind this slider.
                        '&:has(.MuiSlider-valueLabelOpen)': { zIndex: 1 },
                        '& .MuiSlider-valueLabel': {
                          top: 'calc(100% + 10px)',
                          transform: 'scale(0)',
                          transformOrigin: 'top center',
                          '&::before': {
                            top: 0,
                            bottom: 'auto',
                            transform: 'translate(-50%, -50%) rotate(45deg)',
                          },
                          '&.MuiSlider-valueLabelOpen': { transform: 'scale(1)' },
                        },
                      }}
                    />
                    <LimitInput
                      value={contrastRange[1]}
                      min={contrastRange[0]}
                      max={sliderMax}
                      label={`Upper contrast limit for ${channel.channel_name}`}
                      area="hi"
                      onCommit={(v) => setContrast([contrastRange[0], v])}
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
