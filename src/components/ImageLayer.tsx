import { useState, useEffect, useCallback, useMemo, useRef } from 'react';

import { PathLayer } from '@deck.gl/layers';
import { OrthographicViewport } from '@deck.gl/core';
import {
  MultiscaleImageLayer,
  getDefaultInitialViewState,
  ColorPaletteExtension,
  loadOmeZarr,
} from '@hms-dbmi/viv';

import type { Channel, DataSource, OmeTiffDataType } from '../config/types';
import { useOMEZarrConfig } from './dataLoaders';
import { loadSpatialDataImage, useSpatialDataOMEZarrConfig } from './spatialDataLoaders';
import {
  MAX_ACTIVE_CHANNELS,
  DEFAULT_ACTIVE_CHANNELS,
  IMAGE_TILE_CACHE_BYTES,
  CHANNEL_DEFAULT_COLORS,
} from '../config/constants';
import ImageLayerMenu from '../ui/ImageLayerMenu';
import { GammaExtension } from './GammaExtension';
import { parseImageSlice, type ShareSlice } from '../utils/shareState';
import { describeDataLoadError } from '../utils/dataLoadError';
import { colorsForAddedChannels } from '../utils/channelColors';

const DTYPE_BYTES: Record<string, number> = {
  Uint8: 1,
  Int8: 1,
  Uint16: 2,
  Int16: 2,
  Uint32: 4,
  Int32: 4,
  Float32: 4,
  Float64: 8,
};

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
  sharedValue: unknown,
  manifestChannels: any[] | undefined,
  rootUrl: string,
  dataSource: DataSource,
  channelGroups?: Record<string, string[]>,
) => {
  // The loader is kept with the uuid it was loaded for, so for the render(s)
  // between a tissue switch and the new image resolving, the previous tissue's
  // loader is never handed to the new tissue's channel-config hook (which would
  // seed the new tissue's markers and contrast from the wrong image).
  const [loaded, setLoaded] = useState<{ uuid: string; loader: OmeTiffDataType } | null>(null);
  const loader = loaded && loaded.uuid === selectedDatasetUUID ? loaded.loader : null;
  const isSpatialData = dataSource.type === 'spatialData';
  // Both are always called (hook order); only the one matching the tissue's
  // format is handed the loader.
  const { omeTiffConfig: allenConfig } = useOMEZarrConfig(
    isSpatialData ? null : loader,
    manifestChannels,
  );
  const { omeTiffConfig: spatialDataConfig } = useSpatialDataOMEZarrConfig(
    isSpatialData ? loader : null,
    manifestChannels,
    rootUrl,
    isSpatialData ? selectedDatasetUUID : null,
    dataSource.elements,
  );
  const omeTiffConfig = isSpatialData ? spatialDataConfig : allenConfig;
  const [viewState, setViewState] = useState<any>(null);
  // Pixel size of the tissue canvas; shrinks below the window when a UMAP pane
  // shares the screen, and the minimap's red bounds box must follow it.
  const [viewSize, setViewSize] = useState({
    width: window.innerWidth,
    height: window.innerHeight,
  });
  // Set when the OME-Zarr tissue image fails to load (bad/incomplete zarr data
  // at the connected location) — surfaced by App as a dismissible alert. This is
  // the one resource every tissue must have, so its failure isn't a normal
  // "this dataset doesn't have X" case like a missing cells/transcripts group.
  const [imageLoadError, setImageLoadError] = useState<string | null>(null);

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
  const FIRST_LOAD_MAX_MS = 30_000; // hide a first load that never reports back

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

  // Opening a tissue: show the indicator from the start, since onTileLoad only
  // fires once a tile has finished and the first ones are the slowest. Cleared by
  // the first onViewportLoad, by tiles going quiet once they arrive, or at worst
  // after FIRST_LOAD_MAX_MS.
  const visibleRef = useRef(tissueLayerVisible);
  visibleRef.current = tissueLayerVisible;
  useEffect(() => {
    if (!selectedDatasetUUID || !visibleRef.current) return;
    if (showTimerRef.current != null) clearTimeout(showTimerRef.current);
    showTimerRef.current = null;
    if (settleTimerRef.current != null) clearTimeout(settleTimerRef.current);
    settleTimerRef.current = window.setTimeout(endTileLoad, FIRST_LOAD_MAX_MS);
    loadingRef.current = true;
    setTilesLoading(true);
  }, [selectedDatasetUUID, endTileLoad]);

  // A hidden image fetches nothing, so nothing would clear the indicator.
  useEffect(() => {
    if (!tissueLayerVisible || imageLoadError) endTileLoad();
  }, [tissueLayerVisible, imageLoadError, endTileLoad]);

  const extensions = useMemo(() => [new ColorPaletteExtension(), new GammaExtension()], []);

  // Shared-view restore: parse the image slice once (channels + camera). The
  // viewport is applied in the initial setViewState below so the shared camera
  // is the FIRST thing rendered (no flash of the default fit). See utils/shareState.ts.
  const parsedImageShare = useMemo(() => parseImageSlice(sharedValue), [sharedValue]);
  const viewportRestoredRef = useRef(false);

  useEffect(() => {
    manifestContrastSeededRef.current = false;
    setImageLoadError(null);
    if (!selectedDatasetUUID) {
      // Returning to the landing page: clear the image so the next selection
      // re-loads from scratch (previously done in deckLayers' return handler).
      setLoaded(null);
      setViewState(null);
      return;
    }
    let mounted = true;

    // viv's zarrita store fetches metadata with GET only, so buckets whose
    // CORS policy allows nothing else (e.g. public GCS) work as-is.
    const load = isSpatialData
      ? loadSpatialDataImage(rootUrl, selectedDatasetUUID, dataSource.elements)
      : loadOmeZarr(`${rootUrl}/${selectedDatasetUUID}-spatial-viz.zarr/0/`, {
          type: 'multiscales',
        });

    load
      .then((loader: any) => {
        if (!mounted) return;
        setLoaded({ uuid: selectedDatasetUUID, loader });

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
      .catch((err) => {
        console.error(err);
        if (!mounted) return;
        setImageLoadError(describeDataLoadError(err));
      });

    return () => {
      mounted = false;
    };
  }, [selectedDatasetUUID, parsedImageShare, rootUrl, isSpatialData, dataSource.elements]);

  const boundingBoxLayer = useMemo(() => {
    if (!viewState?.detail) return null;

    const { width, height } = viewSize;
    const viewport = new OrthographicViewport({ ...viewState.detail, width, height });

    const tl = viewport.unproject([0, 0]);
    const tr = viewport.unproject([width, 0]);
    const br = viewport.unproject([width, height]);
    const bl = viewport.unproject([0, height]);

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
  }, [viewState, viewSize]);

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
  }, [omeTiffConfig]);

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
  // viv rejects selection keys the image has no axis for, and a SpatialData
  // image is [c, y, x] where the allen one is [t, c, z, y, x].
  const imageAxes: string[] = loader?.data?.[0]?.labels ?? [];
  const hasZ = imageAxes.includes('z');
  const hasT = imageAxes.includes('t');

  const activeChannelObjs = useMemo(() => {
    if (!omeTiffConfig?.channels) return [];
    const byNumber = new Map<number, Channel>(
      omeTiffConfig.channels.map((ch: Channel) => [ch.channel_number, ch]),
    );
    return activeChannels
      .map((n) => byNumber.get(n))
      .filter((ch): ch is Channel => ch !== undefined)
      .slice(0, MAX_ACTIVE_CHANNELS);
  }, [omeTiffConfig, activeChannels]);

  // Kept in its own memo on purpose: viv's MultiscaleImageLayer uses
  // `updateTriggers: { getTileData: [loader, selections] }`, so a new selections
  // array identity drops the tile cache and refetches every tile. Contrast, color,
  // gamma and visibility are shader uniforms and must not touch this reference.
  // hasZ/hasT only change with the image itself, so they don't break that.
  const selections = useMemo(
    () =>
      activeChannelObjs.map((ch) => ({
        ...(hasZ ? { z: 0 } : {}),
        ...(hasT ? { t: 0 } : {}),
        c: ch.channel_number,
      })),
    [activeChannelObjs, hasZ, hasT],
  );

  const imageChannelProps = useMemo(() => {
    const active = activeChannelObjs;
    return {
      selections,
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
    activeChannelObjs,
    selections,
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
    // A tile count, not deck.gl's maxCacheByteSize: that reads tile.content.byteLength,
    // which viv's tiles don't have. Visible tiles are never evicted, whatever the cap.
    const base = loader.data?.[0];
    const tileBytes =
      (base?.tileSize ?? 512) ** 2 *
      Math.max(1, imageChannelProps.selections?.length ?? 1) *
      (DTYPE_BYTES[base?.dtype] ?? 2);
    const maxCacheSize = Math.max(8, Math.floor(IMAGE_TILE_CACHE_BYTES / tileBytes));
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
        maxCacheSize,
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
        maxCacheSize,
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

  // Re-fits the full tissue the way the initial load does (ignoring any shared camera).
  const resetViewport = useCallback(() => {
    if (!loader?.data) return;
    const defaultViewState = getDefaultInitialViewState(
      loader.data,
      { height: window.innerHeight, width: window.innerWidth },
      0.5,
    ) as any;
    setViewState({
      detail: { ...defaultViewState, id: 'detail' },
      overview: { ...defaultViewState, id: 'overview', zoom: defaultViewState.zoom - 2.5 },
    });
  }, [loader]);

  // Adds one marker, or every band of an RGB group at once (see utils/channelGroups).
  // All-or-nothing against the cap: a group that doesn't fit is rejected outright
  // rather than displayed with bands missing. The menu disables such an option, so
  // this is the backstop.
  const addChannels = useCallback(
    (channelNumbers: number[]) => {
      setActiveChannels((prev) => {
        const toAdd = channelNumbers.filter((n) => !prev.includes(n));
        if (toAdd.length === 0 || prev.length + toAdd.length > MAX_ACTIVE_CHANNELS) return prev;
        return [...prev, ...toAdd];
      });
      // Each added marker gets a color no displayed marker has (see utils/channelColors).
      const toAdd = channelNumbers.filter((n) => !activeChannels.includes(n));
      if (toAdd.length > 0 && activeChannels.length + toAdd.length <= MAX_ACTIVE_CHANNELS) {
        const defaults = new Map<number, [number, number, number]>(
          (omeTiffConfig?.channels ?? []).map((ch: Channel) => [
            ch.channel_number,
            ch.color as [number, number, number],
          ]),
        );
        const displayed = activeChannels.flatMap((n) => {
          const c = channelColorOverrides[n] ?? defaults.get(n);
          return c ? [c] : [];
        });
        const assigned = colorsForAddedChannels(
          toAdd,
          displayed,
          defaults,
          channelColorOverrides,
          CHANNEL_DEFAULT_COLORS,
          new Set(
            (omeTiffConfig?.channels ?? [])
              .filter((ch: Channel) => ch.colorFromManifest)
              .map((ch: Channel) => ch.channel_number),
          ),
        );
        if (Object.keys(assigned).length > 0) {
          setChannelColorOverrides((prev) => ({ ...prev, ...assigned }));
        }
      }
      if (isolatedChannel !== null) {
        // A marker is isolated: the newly added ones stay hidden for now, but are
        // recorded as visible in the restore snapshot so they appear once isolation
        // ends (matching the normal "added markers start visible" behavior).
        setChannelVisibility((prev) => ({
          ...prev,
          ...Object.fromEntries(channelNumbers.map((n) => [n, false])),
        }));
        setPreIsolationVisibility((prev) => ({
          ...(prev || {}),
          ...Object.fromEntries(channelNumbers.map((n) => [n, true])),
        }));
      } else {
        // Adding a marker (re)enables its eye toggle so it renders immediately.
        setChannelVisibility((prev) => ({
          ...prev,
          ...Object.fromEntries(channelNumbers.map((n) => [n, true])),
        }));
      }
    },
    [
      setActiveChannels,
      setChannelVisibility,
      isolatedChannel,
      setPreIsolationVisibility,
      activeChannels,
      omeTiffConfig,
      channelColorOverrides,
      setChannelColorOverrides,
    ],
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

  const clearChannels = useCallback(() => {
    setActiveChannels([]);
    setIsolatedChannel(null);
    setPreIsolationVisibility(null);
  }, [setActiveChannels, setIsolatedChannel, setPreIsolationVisibility]);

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

  // ---- Tissue sidebar panel (see ui/ImageLayerMenu) ----
  const renderControls = () => (
    <ImageLayerMenu
      channels={omeTiffConfig?.channels ?? []}
      channelGroups={channelGroups}
      imageLevels={loader?.data ?? null}
      activeChannels={activeChannels}
      channelVisibility={channelVisibility}
      setChannelVisibility={setChannelVisibility}
      channelContrast={channelContrast}
      setChannelContrast={setChannelContrast}
      channelColorOverrides={channelColorOverrides}
      setChannelColorOverrides={setChannelColorOverrides}
      channelGamma={channelGamma}
      setChannelGamma={setChannelGamma}
      channelControlsExpanded={channelControlsExpanded}
      setChannelControlsExpanded={setChannelControlsExpanded}
      isolatedChannel={isolatedChannel}
      maxAlertDismissed={maxAlertDismissed}
      setMaxAlertDismissed={setMaxAlertDismissed}
      addChannels={addChannels}
      removeChannel={removeChannel}
      clearChannels={clearChannels}
      toggleIsolate={toggleIsolate}
    />
  );

  return {
    imageLayers,
    boundingBoxLayer,
    viewSize,
    setViewSize,
    minimapBox,
    loader,
    viewState,
    omeTiffConfig,
    handleViewStateChange,
    resetViewport,
    renderControls,
    shareSlice,
    imageLegend,
    tilesLoading,
    imageLoadError,
    // Tile edge viv derived from the level-0 chunks; null until the image loads.
    imageTileSize: (loader?.data?.[0]?.tileSize as number | undefined) ?? null,
  };
};
