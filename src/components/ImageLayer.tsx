import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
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

import { PathLayer } from '@deck.gl/layers';
import { OrthographicViewport } from '@deck.gl/core';
import {
  MultiscaleImageLayer,
  getDefaultInitialViewState,
  ColorPaletteExtension,
  loadOmeZarr,
} from '@hms-dbmi/viv';

import type { Channel, OmeTiffDataType } from '../config/types';
import { useOMEZarrConfig } from './dataLoaders';
import { ROOT_URL, MAX_ACTIVE_CHANNELS, DEFAULT_ACTIVE_CHANNELS } from '../config/constants';
import { ColorSwatchPicker } from './ColorSwatchPicker';
import { GammaExtension } from './GammaExtension';
import { parseImageSlice, type ShareSlice } from '../utils/shareState';

const NO_DROPPED: string[] = []; // image channels are uuid-stable, so nothing is ever dropped

// --- custom hook to persist state automatically by dataset UUID ---
function usePerDatasetState<T>(uuid: string | null, initialValue: T) {
  const [stateMap, setStateMap] = useState<Record<string, T>>({});
  const initRef = useRef(initialValue); // cache initial value to prevent reference loops

  // get current value from map, or fallback to the initial value
  const value = uuid && stateMap[uuid] !== undefined ? stateMap[uuid] : initRef.current;

  const setValue = useCallback(
    (action: T | ((prev: T) => T)) => {
      if (!uuid) return;
      setStateMap((prevMap) => {
        const prevVal = prevMap[uuid] !== undefined ? prevMap[uuid] : initRef.current;
        const nextVal = typeof action === 'function' ? (action as (prev: T) => T)(prevVal) : action;
        return { ...prevMap, [uuid]: nextVal };
      });
    },
    [uuid],
  );

  return [value, setValue] as const;
}

// Encapsulates the tissue image layer: OME-Zarr loading, the shared view state,
// per-channel visibility/contrast/color, the rendered image layers, the minimap
// overview + bounding box, and the tissue sidebar UI. Mirrors useCellsLayer /
// useTranscriptsLayer. `loader` and `viewState` are returned because the DeckGL
// views, minimap, and scale-bar legend (still composed in deckLayers) need them.
export const useImageLayer = (
  selectedDatasetUUID: string | null,
  tissueLayerVisible: boolean,
  sharedValue?: unknown,
  manifestChannels?: any[],
) => {
  const [loader, setLoader] = useState<OmeTiffDataType | null>(null);
  const { omeTiffConfig } = useOMEZarrConfig(loader, manifestChannels);
  const [viewState, setViewState] = useState<any>(null);

  // True while viv is actually fetching tiles for the current viewport (e.g. after
  // a pan/zoom, while high-res tiles stream in over the low-res placeholder).
  // Drives a small on-canvas indicator so the app doesn't look frozen/stuck at low
  // res. Driven by real tile-load events (NOT the pan/zoom event) — a pan that
  // needs no new tiles fires no tile loads, so the indicator never appears/sticks.
  const [tilesLoading, setTilesLoading] = useState(false);
  const loadingRef = useRef(false); // mirrors tilesLoading for stale-free checks
  const showTimerRef = useRef<number | null>(null); // debounce before showing
  const settleTimerRef = useRef<number | null>(null); // safety hide if loads go quiet

  const SHOW_DELAY_MS = 120; // ignore tile loads that resolve almost instantly
  const SETTLE_MS = 800; // hide if no tile has loaded for this long (no onViewportLoad)

  const endTileLoad = useCallback(() => {
    if (showTimerRef.current != null) {
      clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
    if (settleTimerRef.current != null) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    loadingRef.current = false;
    setTilesLoading(false);
  }, []);

  // Called on each tile load: show the indicator (debounced) and (re)arm the
  // settle timer so it force-hides if tiles stop arriving without onViewportLoad.
  const handleTileLoad = useCallback(() => {
    if (settleTimerRef.current != null) clearTimeout(settleTimerRef.current);
    settleTimerRef.current = window.setTimeout(() => {
      endTileLoad();
    }, SETTLE_MS);

    if (loadingRef.current || showTimerRef.current != null) return;
    showTimerRef.current = window.setTimeout(() => {
      showTimerRef.current = null;
      loadingRef.current = true;
      setTilesLoading(true);
    }, SHOW_DELAY_MS);
  }, [endTileLoad]);

  // Clear any pending timers on unmount.
  useEffect(
    () => () => {
      if (showTimerRef.current != null) clearTimeout(showTimerRef.current);
      if (settleTimerRef.current != null) clearTimeout(settleTimerRef.current);
    },
    [],
  );

  const extensions = useMemo(() => [new ColorPaletteExtension(), new GammaExtension()], []);

  // Shared-view restore: parse the image slice once (channels + camera). The
  // viewport is applied in the initial setViewState below so the shared camera
  // is the FIRST thing rendered (no flash of the default fit). See utils/shareState.ts.
  const parsedImageShare = useMemo(() => parseImageSlice(sharedValue), [sharedValue]);
  const viewportRestoredRef = useRef(false);

  useEffect(() => {
    manifestContrastSeededRef.current = false;
    if (!selectedDatasetUUID) {
      // Returning to the landing page: clear the image so the next selection
      // re-loads from scratch (previously done in deckLayers' return handler).
      setLoader(null);
      setViewState(null);
      return;
    }
    let mounted = true;

    const zarrUrl = `${ROOT_URL}/${selectedDatasetUUID}-spatial-viz.zarr/0/`;

    loadOmeZarr(zarrUrl, { type: 'multiscales' })
      .then((loader: any) => {
        if (!mounted) return;
        setLoader(loader);

        if (loader?.data) {
          const defaultViewState = getDefaultInitialViewState(
            loader.data,
            { height: window.innerHeight, width: window.innerWidth },
            0.5,
          ) as any;
          // On first load from a ?share link, open directly at the shared camera
          // (target + zoom). Once-guarded so navigating away and back to this
          // tissue resets to the default fit rather than re-snapping.
          const sharedViewport = viewportRestoredRef.current
            ? undefined
            : parsedImageShare?.viewport;
          if (sharedViewport) viewportRestoredRef.current = true;
          setViewState({
            detail: {
              ...defaultViewState,
              id: 'detail',
              ...(sharedViewport?.target !== undefined ? { target: sharedViewport.target } : {}),
              ...(sharedViewport?.zoom !== undefined ? { zoom: sharedViewport.zoom } : {}),
            },
            overview: { ...defaultViewState, id: 'overview', zoom: defaultViewState.zoom - 2.5 },
          });
        }
      })
      .catch(console.error);

    return () => {
      mounted = false;
    };
  }, [selectedDatasetUUID, parsedImageShare]);

  const boundingBoxLayer = useMemo(() => {
    if (!viewState?.detail) return null;

    const viewport = new OrthographicViewport({
      ...viewState.detail,
      width: window.innerWidth,
      height: window.innerHeight,
    });

    const tl = viewport.unproject([0, 0]);
    const tr = viewport.unproject([window.innerWidth, 0]);
    const br = viewport.unproject([window.innerWidth, window.innerHeight]);
    const bl = viewport.unproject([0, window.innerHeight]);

    return new PathLayer({
      id: 'minimap-bounding-box',
      data: [{ path: [tl, tr, br, bl, tl] }],
      getPath: (d: any) => d.path,
      getColor: [255, 0, 0, 255],
      getWidth: 2,
      widthUnits: 'pixels',
      updateTriggers: {
        getPath: [viewState.detail],
      },
    });
  }, [viewState]);

  // On-screen size of the minimap (OverviewView) box, so we can draw a border
  // around the whole box. Mirrors viv's sizing: the longer side is clamped to
  // 200px and the shorter side scales by the image aspect ratio.
  const minimapBox = useMemo(() => {
    const shape = loader?.data?.[0]?.shape;
    if (!shape || shape.length < 2) return null;
    const rasterWidth = shape[shape.length - 1];
    const rasterHeight = shape[shape.length - 2];
    if (!rasterWidth || !rasterHeight) return null;
    const MAX = 200;
    return rasterWidth >= rasterHeight
      ? { width: MAX, height: MAX * (rasterHeight / rasterWidth) }
      : { width: MAX * (rasterWidth / rasterHeight), height: MAX };
  }, [loader]);

  // Ordered channel_numbers of the markers currently DISPLAYED (fed to viv). A
  // subset of all available channels — users add/remove markers, capped at
  // MAX_ACTIVE_CHANNELS (viv's hard shader limit). channelVisibility is the quick
  // eye toggle for an active marker; contrast/colors are keyed by channel_number.
  const [activeChannels, setActiveChannels] = usePerDatasetState<number[]>(selectedDatasetUUID, []);
  const [channelVisibility, setChannelVisibility] = usePerDatasetState<Record<number, boolean>>(
    selectedDatasetUUID,
    {},
  );
  const [channelContrast, setChannelContrast] = usePerDatasetState<
    Record<number, [number, number]>
  >(selectedDatasetUUID, {});
  const [channelColorOverrides, setChannelColorOverrides] = usePerDatasetState<
    Record<number, [number, number, number]>
  >(selectedDatasetUUID, {});
  const [channelGamma, setChannelGamma] = usePerDatasetState<Record<number, number>>(
    selectedDatasetUUID,
    {},
  );
  // Which markers have their contrast/gamma sliders expanded (collapsed by default).
  const [channelControlsExpanded, setChannelControlsExpanded] = usePerDatasetState<
    Record<number, boolean>
  >(selectedDatasetUUID, {});
  // Quick-isolate: the channel_number currently isolated (all others hidden), or
  // null. preIsolationVisibility snapshots the eye-toggle state from just before
  // isolation so turning it off restores it — channels already unchecked stay
  // unchecked. Both are per-dataset so they reset on tissue switch.
  const [isolatedChannel, setIsolatedChannel] = usePerDatasetState<number | null>(
    selectedDatasetUUID,
    null,
  );
  const [preIsolationVisibility, setPreIsolationVisibility] = usePerDatasetState<Record<
    number,
    boolean
  > | null>(selectedDatasetUUID, null);
  // Whether the "max markers reached" alert has been dismissed. Re-armed whenever
  // the user drops back below the cap, so it shows again the next time they hit it.
  const [maxAlertDismissed, setMaxAlertDismissed] = usePerDatasetState<boolean>(
    selectedDatasetUUID,
    false,
  );

  useEffect(() => {
    if (activeChannels.length < MAX_ACTIVE_CHANNELS) setMaxAlertDismissed(false);
  }, [activeChannels, setMaxAlertDismissed]);

  // Tracks whether contrast has been seeded from manifest data for this tissue.
  // Allows a one-time re-seed if manifest channels arrive after the initial
  // omero-based seed (manifest is the source of truth; omero is the fallback).
  const manifestContrastSeededRef = useRef(false);

  useEffect(() => {
    if (omeTiffConfig?.channels) {
      setActiveChannels((prev) => {
        if (prev.length > 0) return prev;
        // Seed with the channels prep marked active (falling back to all channels
        // when none are flagged), showing the default number of markers (fewer than
        // viv's hard cap; slice naturally shows all when fewer exist).
        const flagged = omeTiffConfig.channels.filter((ch: Channel) => ch.active);
        const seed = (flagged.length > 0 ? flagged : omeTiffConfig.channels)
          .slice(0, DEFAULT_ACTIVE_CHANNELS)
          .map((ch: Channel) => ch.channel_number);
        return seed;
      });

      const hasManifestContrast = omeTiffConfig.contrastFromManifest;
      setChannelContrast((prev) => {
        const isEmpty = Object.keys(prev).length === 0;
        // Always seed when empty. Also allow one re-seed when manifest contrast
        // arrives after an initial omero-based seed.
        if (!isEmpty && (manifestContrastSeededRef.current || !hasManifestContrast)) return prev;
        if (hasManifestContrast) manifestContrastSeededRef.current = true;
        const initialContrast: Record<number, [number, number]> = {};
        omeTiffConfig.channels.forEach((ch: Channel) => {
          initialContrast[ch.channel_number] = [ch.contrast.defaultLower, ch.contrast.defaultUpper];
        });
        return initialContrast;
      });
    }
    // Depend ONLY on omeTiffConfig — NOT on the setters. The per-dataset setters
    // change identity on every tissue switch (useCallback([uuid])); including them
    // re-fires this effect during a switch while omeTiffConfig is still the PREVIOUS
    // tissue's (the new zarr hasn't loaded yet), which would seed the new tissue's
    // channels with the old tissue's defaults and the "seed if empty" guard would
    // then lock that in — i.e. contrast/visibility leaking between tissues. Firing
    // only when omeTiffConfig changes keeps the seed aligned to the loaded tissue.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [omeTiffConfig, setChannelContrast, setActiveChannels]);

  // --- Shared-view restore (see utils/shareState.ts contract) ---
  // When opened from a ?share link for THIS dataset, overwrite the seed-if-empty
  // channel defaults above with the shared visibility + contrast, exactly once.
  // The guard flips synchronously before the setters so StrictMode's double-effect
  // (and omeTiffConfig re-renders) can't re-apply it and clobber later user edits.
  // NOTE: refactoring the seed effect above must keep this restore running after
  // it — there is no integration test guarding the restore path.
  const imageRestoreDoneRef = useRef(false);
  useEffect(() => {
    if (!parsedImageShare || imageRestoreDoneRef.current || !omeTiffConfig?.channels) return;
    imageRestoreDoneRef.current = true;
    setActiveChannels(parsedImageShare.active.slice(0, MAX_ACTIVE_CHANNELS));
    setChannelVisibility(parsedImageShare.visibility);
    setChannelContrast(parsedImageShare.contrast);
    if (parsedImageShare.colors) setChannelColorOverrides(parsedImageShare.colors);
    if (parsedImageShare.gamma) setChannelGamma(parsedImageShare.gamma);
  }, [
    parsedImageShare,
    omeTiffConfig,
    setActiveChannels,
    setChannelVisibility,
    setChannelContrast,
    setChannelColorOverrides,
    setChannelGamma,
  ]);

  // Serializes the live per-channel visibility + contrast + color overrides (all
  // keyed by channel_number) plus the detail-view camera (pan + zoom). Color
  // overrides and viewport are omitted when not set.
  const serializeImageShare = useCallback(() => {
    const detail = viewState?.detail;
    const viewport =
      detail && (detail.target !== undefined || detail.zoom !== undefined)
        ? {
            ...(detail.target !== undefined ? { target: detail.target } : {}),
            ...(detail.zoom !== undefined ? { zoom: detail.zoom } : {}),
          }
        : undefined;
    return {
      active: activeChannels,
      visibility: channelVisibility,
      contrast: channelContrast,
      ...(Object.keys(channelColorOverrides).length ? { colors: channelColorOverrides } : {}),
      ...(Object.keys(channelGamma).length ? { 'gamma correction': channelGamma } : {}),
      ...(viewport ? { viewport } : {}),
    };
  }, [
    activeChannels,
    channelVisibility,
    channelContrast,
    channelColorOverrides,
    channelGamma,
    viewState,
  ]);
  const shareSlice: ShareSlice = useMemo(
    () => ({ key: 'image', serialize: serializeImageShare, dropped: NO_DROPPED }),
    [serializeImageShare],
  );

  // Build the viv props from ONLY the active (displayed) channels, mapping each
  // channel_number back to its Channel. This keeps the arrays within viv's
  // MAX_CHANNELS limit regardless of how many markers the dataset carries.
  const imageChannelProps = useMemo(() => {
    if (!omeTiffConfig?.channels) {
      return { selections: [], colors: [], contrastLimits: [], channelsVisible: [], gammas: [] };
    }

    const byNumber = new Map<number, Channel>(
      omeTiffConfig.channels.map((ch: Channel) => [ch.channel_number, ch]),
    );
    const active = activeChannels
      .map((n) => byNumber.get(n))
      .filter((ch): ch is Channel => ch !== undefined)
      .slice(0, MAX_ACTIVE_CHANNELS);

    return {
      selections: active.map((ch) => ({ z: 0, t: 0, c: ch.channel_number })),
      colors: active.map((ch) => channelColorOverrides[ch.channel_number] || ch.color),
      contrastLimits: active.map(
        (ch) =>
          channelContrast[ch.channel_number] || [
            ch.contrast.defaultLower,
            ch.contrast.defaultUpper,
          ],
      ),
      channelsVisible: active.map((ch) => channelVisibility[ch.channel_number] ?? true),
      gammas: active.map((ch) => channelGamma[ch.channel_number] ?? 1),
    };
  }, [
    omeTiffConfig,
    activeChannels,
    channelContrast,
    channelVisibility,
    channelColorOverrides,
    channelGamma,
  ]);

  // Marker legend for the exported image: the active channels that are actually
  // rendered right now — i.e. the whole tissue layer is on (tissueLayerVisible)
  // AND the channel's own eye toggle is on. Each entry carries the color the
  // channel is drawn with (override or default). Empty when the layer is hidden.
  const imageLegend = useMemo(() => {
    if (!tissueLayerVisible || !omeTiffConfig?.channels) return [];
    const byNumber = new Map<number, Channel>(
      omeTiffConfig.channels.map((ch: Channel) => [ch.channel_number, ch]),
    );
    return activeChannels
      .map((n) => byNumber.get(n))
      .filter((ch): ch is Channel => ch !== undefined)
      .slice(0, MAX_ACTIVE_CHANNELS)
      .filter((ch) => channelVisibility[ch.channel_number] ?? true)
      .map((ch) => ({
        name: ch.channel_name,
        color: (channelColorOverrides[ch.channel_number] || ch.color) as [number, number, number],
      }));
  }, [tissueLayerVisible, omeTiffConfig, activeChannels, channelVisibility, channelColorOverrides]);

  // The detail + overview image layers. The layerFilter in deckLayers routes
  // each to its view by id; the bounding box is returned separately.
  const imageLayers = useMemo(() => {
    if (!loader) return [];
    return [
      new MultiscaleImageLayer({
        id: 'multiscale-image-layer',
        loader: loader.data,
        contrastLimits: imageChannelProps.contrastLimits,
        colors: imageChannelProps.colors,
        channelsVisible: imageChannelProps.channelsVisible,
        selections: imageChannelProps.selections,
        gammas: imageChannelProps.gammas,
        // Hide via BOTH visible and opacity: visible:false halts tile fetching
        // (a hidden opacity-0 layer stays mounted and its TileLayer keeps fetching
        // viewport tiles on every pan/zoom), while opacity:0 also clears the
        // static low-res image left rendered on the deck.gl canvas. Re-shown tiles
        // re-fetch, causing a brief reload flash.
        visible: tissueLayerVisible,
        opacity: tissueLayerVisible ? 1 : 0,
        extensions: extensions,
        // Show the indicator while tiles stream in; clear it once the viewport's
        // tiles have all finished. onTileLoad also drives the settle-timer safety
        // net so the indicator can never stick when onViewportLoad doesn't fire.
        onTileLoad: handleTileLoad,
        onViewportLoad: endTileLoad,
      } as any),

      new MultiscaleImageLayer({
        id: 'overview-image-layer',
        loader: loader.data,
        contrastLimits: imageChannelProps.contrastLimits,
        colors: imageChannelProps.colors,
        channelsVisible: imageChannelProps.channelsVisible,
        selections: imageChannelProps.selections,
        gammas: imageChannelProps.gammas,
        extensions: extensions,
        // Overview/minimap shares the same loader; gate it too so hiding the
        // tissue layer halts ALL tile fetching, not just the detail view.
        visible: tissueLayerVisible,
      } as any),
    ];
  }, [loader, imageChannelProps, extensions, tissueLayerVisible, handleTileLoad, endTileLoad]);

  // Detail-view pan/zoom handler. The scale-bar legend derives its label and bar
  // length from this view state on re-render (see SizeLegend), so we just store it.
  const handleViewStateChange = useCallback(({ viewId, viewState: newViewState }: any) => {
    if (viewId === 'detail') {
      setViewState((prev: any) => ({
        ...prev,
        detail: newViewState,
      }));
    }
  }, []);

  const addChannel = useCallback(
    (channelNumber: number) => {
      setActiveChannels((prev) =>
        prev.includes(channelNumber) || prev.length >= MAX_ACTIVE_CHANNELS
          ? prev
          : [...prev, channelNumber],
      );
      if (isolatedChannel !== null) {
        // A marker is isolated: the newly added one stays hidden for now, but is
        // recorded as visible in the restore snapshot so it appears once isolation
        // ends (matching the normal "added markers start visible" behavior).
        setChannelVisibility((prev) => ({ ...prev, [channelNumber]: false }));
        setPreIsolationVisibility((prev) => ({ ...(prev || {}), [channelNumber]: true }));
      } else {
        // Adding a marker (re)enables its eye toggle so it renders immediately.
        setChannelVisibility((prev) => ({ ...prev, [channelNumber]: true }));
      }
    },
    [setActiveChannels, setChannelVisibility, isolatedChannel, setPreIsolationVisibility],
  );

  const removeChannel = useCallback(
    (channelNumber: number) => {
      setActiveChannels((prev) => prev.filter((n) => n !== channelNumber));
      // Removing the isolated marker ends isolation (nothing left to restore to).
      if (isolatedChannel === channelNumber) {
        setIsolatedChannel(null);
        setPreIsolationVisibility(null);
      }
    },
    [setActiveChannels, isolatedChannel, setIsolatedChannel, setPreIsolationVisibility],
  );

  // Quick-isolate a marker: hide every other active channel, keep this one on.
  // Re-clicking the isolated marker restores the pre-isolation eye-toggle state
  // (channels that were already unchecked stay unchecked). Isolating a different
  // marker while one is active keeps the ORIGINAL snapshot as the restore point.
  const toggleIsolate = useCallback(
    (channelNumber: number) => {
      if (isolatedChannel === channelNumber) {
        if (preIsolationVisibility) setChannelVisibility(preIsolationVisibility);
        setIsolatedChannel(null);
        setPreIsolationVisibility(null);
        return;
      }
      // Snapshot the effective visibility (default true) of the active channels the
      // first time we enter isolation; preserve it when switching between markers.
      if (isolatedChannel === null) {
        const snapshot: Record<number, boolean> = {};
        activeChannels.forEach((n) => {
          snapshot[n] = channelVisibility[n] ?? true;
        });
        setPreIsolationVisibility(snapshot);
      }
      setChannelVisibility((prev) => {
        const next = { ...prev };
        activeChannels.forEach((n) => {
          next[n] = n === channelNumber;
        });
        return next;
      });
      setIsolatedChannel(channelNumber);
    },
    [
      isolatedChannel,
      preIsolationVisibility,
      activeChannels,
      channelVisibility,
      setChannelVisibility,
      setIsolatedChannel,
      setPreIsolationVisibility,
    ],
  );

  // ---- Tissue sidebar panel: displayed markers (color, visibility, contrast,
  // remove) + an "add marker" picker over the channels available in the data ----
  const renderControls = () => {
    const channels: Channel[] = omeTiffConfig?.channels ?? [];
    const byNumber = new Map<number, Channel>(channels.map((ch) => [ch.channel_number, ch]));
    const activeList = activeChannels
      .map((n) => byNumber.get(n))
      .filter((ch): ch is Channel => ch !== undefined);
    const available = channels
      .filter((ch) => !activeChannels.includes(ch.channel_number))
      .sort((a, b) => a.channel_name.localeCompare(b.channel_name));
    const atMax = activeChannels.length >= MAX_ACTIVE_CHANNELS;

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
              InputLabelProps={{ shrink: true }}
            />
          ) : (
            <Autocomplete
              size="small"
              fullWidth
              disabled={atMax}
              options={available.map((channel) => ({
                label: channel.channel_name,
                value: channel.channel_number,
              }))}
              value={null}
              blurOnSelect
              clearOnBlur
              onChange={(_, newValue) => {
                if (newValue) addChannel(newValue.value);
              }}
              isOptionEqualToValue={(option, val) => option.value === val.value}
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
          {activeList.map((channel: Channel) => {
            const isVisible = channelVisibility[channel.channel_number] ?? true;
            const contrastRange = channelContrast[channel.channel_number] ?? [
              channel.contrast.defaultLower,
              channel.contrast.defaultUpper,
            ];
            const gammaValue = channelGamma[channel.channel_number] ?? 1;
            const isExpanded = channelControlsExpanded[channel.channel_number] ?? false;
            const isIsolated = isolatedChannel === channel.channel_number;

            return (
              <Box key={channel.channel_number} sx={{ mb: 2 }}>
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

                  <Tooltip title={channel.channel_name} enterDelay={1000} enterNextDelay={1000}>
                    <Typography
                      variant="body1"
                      noWrap
                      sx={{ opacity: 1, flexGrow: 1, minWidth: 0, lineHeight: 1 }}
                    >
                      {channel.channel_name}
                    </Typography>
                  </Tooltip>

                  <Tooltip
                    enterDelay={250}
                    title={isIsolated ? 'Show all markers' : 'Isolate marker'}
                  >
                    <IconButton
                      size="small"
                      aria-label={
                        isIsolated ? `Show all markers` : `Isolate ${channel.channel_name}`
                      }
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

                  <Tooltip enterDelay={250} title="Adjust contrast & gamma">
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

                  <Tooltip enterDelay={250} title="Remove marker">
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
                        theme.palette.mode === 'dark'
                          ? 'rgba(255,255,255,0.04)'
                          : 'rgba(0,0,0,0.02)',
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
  };

  return {
    imageLayers,
    boundingBoxLayer,
    minimapBox,
    loader,
    viewState,
    omeTiffConfig,
    handleViewStateChange,
    renderControls,
    shareSlice,
    imageLegend,
    tilesLoading,
  };
};
