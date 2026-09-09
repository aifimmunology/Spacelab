import { useMemo } from 'react';

import { MAX_ACTIVE_CHANNELS } from '../config/constants';
import type { Channel, TiffConfig } from '../config/types';
import { boundedSearch, resolveUniqueName, ViewerInvariantError } from './invariants';
import type { ImageViewerSnapshot, ViewerAction, ViewerSliceAdapter } from './types';

type StateSetter<T> = (action: T | ((previous: T) => T)) => void;
const MAX_CONTEXT_CHANNELS = 32;

export function selectContextChannels(
  channels: readonly Channel[],
  activeChannels: readonly number[],
): Channel[] {
  const active = new Set(activeChannels);
  return [
    ...channels.filter((channel) => active.has(channel.channel_number)),
    ...channels.filter((channel) => !active.has(channel.channel_number)),
  ].slice(0, MAX_CONTEXT_CHANNELS);
}

export interface ImageViewerAdapterOptions {
  loader: unknown;
  omeTiffConfig: TiffConfig | undefined;
  viewState: any;
  activeChannels: number[];
  channelVisibility: Record<number, boolean>;
  channelContrast: Record<number, [number, number]>;
  channelGamma: Record<number, number>;
  isolatedChannel: number | null;
  preIsolationVisibility: Record<number, boolean> | null;
  setActiveChannels: StateSetter<number[]>;
  setChannelVisibility: StateSetter<Record<number, boolean>>;
  setChannelContrast: StateSetter<Record<number, [number, number]>>;
  setChannelGamma: StateSetter<Record<number, number>>;
  setIsolatedChannel: StateSetter<number | null>;
  setPreIsolationVisibility: StateSetter<Record<number, boolean> | null>;
  toggleIsolate: (channelNumber: number) => void;
  handleViewStateChange: (event: any) => void;
}

export function useImageViewerAdapter({
  loader,
  omeTiffConfig,
  viewState,
  activeChannels,
  channelVisibility,
  channelContrast,
  channelGamma,
  isolatedChannel,
  preIsolationVisibility,
  setActiveChannels,
  setChannelVisibility,
  setChannelContrast,
  setChannelGamma,
  setIsolatedChannel,
  setPreIsolationVisibility,
  toggleIsolate,
  handleViewStateChange,
}: ImageViewerAdapterOptions): ViewerSliceAdapter<ImageViewerSnapshot> {
  const viewerChannelSnapshots = useMemo(() => {
    const channels = omeTiffConfig?.channels ?? [];
    return selectContextChannels(channels, activeChannels).map((channel: Channel) => ({
      number: channel.channel_number,
      name: channel.channel_name,
      active: activeChannels.includes(channel.channel_number),
      visible: channelVisibility[channel.channel_number] ?? true,
      isolated: isolatedChannel === channel.channel_number,
      contrast: (channelContrast[channel.channel_number] ?? [
        channel.contrast.defaultLower,
        channel.contrast.defaultUpper,
      ]) as [number, number],
      contrastBounds: [channel.contrast.min, channel.contrast.max] as [number, number],
      gamma: channelGamma[channel.channel_number] ?? 1,
    }));
  }, [
    activeChannels,
    channelContrast,
    channelGamma,
    channelVisibility,
    isolatedChannel,
    omeTiffConfig,
  ]);

  const viewerSnapshot = useMemo<ImageViewerSnapshot>(() => {
    const channelCount = omeTiffConfig?.channels?.length ?? 0;
    const detail = viewState?.detail;
    return {
      ready: loader !== null && channelCount > 0,
      channelCount,
      channels: viewerChannelSnapshots,
      channelsTruncated: channelCount > viewerChannelSnapshots.length,
      maxActiveChannels: MAX_ACTIVE_CHANNELS,
      viewport:
        detail && (detail.target !== undefined || detail.zoom !== undefined)
          ? {
              ...(detail.target !== undefined
                ? { target: detail.target as readonly number[] }
                : {}),
              ...(detail.zoom !== undefined
                ? { zoom: detail.zoom as number | readonly number[] }
                : {}),
            }
          : null,
    };
  }, [loader, omeTiffConfig, viewState, viewerChannelSnapshots]);

  const viewerAdapter = useMemo<ViewerSliceAdapter<ImageViewerSnapshot>>(() => {
    const channels = (omeTiffConfig?.channels ?? []) as Channel[];
    const names = channels.map((channel) => channel.channel_name);
    const channelFor = (name: string) => {
      const resolved = resolveUniqueName(name, names, 'Image channel');
      return channels.find((channel) => channel.channel_name === resolved)!;
    };
    const channelNumbers = (requested: readonly string[]) => {
      const numbers = requested.map((name) => channelFor(name).channel_number);
      if (new Set(numbers).size !== numbers.length) {
        throw new ViewerInvariantError(
          'duplicate_channel',
          'The active image channel list resolves to duplicate channels.',
        );
      }
      return numbers;
    };
    const requireReady = () => {
      if (!loader || channels.length === 0) {
        throw new ViewerInvariantError('image_not_ready', 'Image channels are not loaded yet.');
      }
    };
    const validateActive = (channel: Channel) => {
      if (!activeChannels.includes(channel.channel_number)) {
        throw new ViewerInvariantError(
          'inactive_channel',
          `Image channel “${channel.channel_name}” is not in the active channel set.`,
        );
      }
    };
    const setDetailViewport = (next: {
      target?: readonly number[];
      zoom?: number | readonly number[];
    }) => {
      handleViewStateChange({
        viewId: 'detail',
        viewState: { ...viewState.detail, ...next },
      });
    };
    const accepts = (action: ViewerAction) => action.type.startsWith('image.');

    return {
      snapshot: viewerSnapshot,
      revisionKey: JSON.stringify([
        activeChannels,
        channelVisibility,
        channelContrast,
        channelGamma,
        isolatedChannel,
        viewerSnapshot.viewport,
      ]),
      accepts,
      wouldChange(action) {
        if (!accepts(action)) return false;
        requireReady();
        switch (action.type) {
          case 'image.set_channels': {
            const numbers = channelNumbers(action.channels);
            if (numbers.length > MAX_ACTIVE_CHANNELS) {
              throw new ViewerInvariantError(
                'too_many_channels',
                `At most ${MAX_ACTIVE_CHANNELS} image channels can be active.`,
              );
            }
            return (
              numbers.length !== activeChannels.length ||
              numbers.some((number, index) => number !== activeChannels[index])
            );
          }
          case 'image.set_channel_visibility': {
            const channel = channelFor(action.channel);
            validateActive(channel);
            return (channelVisibility[channel.channel_number] ?? true) !== action.visible;
          }
          case 'image.isolate_channel': {
            if (action.channel === null) return isolatedChannel !== null;
            const channel = channelFor(action.channel);
            validateActive(channel);
            return isolatedChannel !== channel.channel_number;
          }
          case 'image.set_contrast': {
            const channel = channelFor(action.channel);
            const [lower, upper] = action.range;
            if (lower < channel.contrast.min || upper > channel.contrast.max) {
              throw new ViewerInvariantError(
                'contrast_out_of_bounds',
                `Contrast for “${channel.channel_name}” must stay within ${channel.contrast.min}–${channel.contrast.max}.`,
              );
            }
            const current = channelContrast[channel.channel_number] ?? [
              channel.contrast.defaultLower,
              channel.contrast.defaultUpper,
            ];
            return current[0] !== lower || current[1] !== upper;
          }
          case 'image.set_gamma': {
            const channel = channelFor(action.channel);
            return (channelGamma[channel.channel_number] ?? 1) !== action.gamma;
          }
          case 'image.set_viewport': {
            if (!viewState?.detail) {
              throw new ViewerInvariantError(
                'viewport_not_ready',
                'The image viewport is not ready.',
              );
            }
            if (
              action.zoom !== undefined &&
              ((typeof viewState.detail.minZoom === 'number' &&
                action.zoom < viewState.detail.minZoom) ||
                (typeof viewState.detail.maxZoom === 'number' &&
                  action.zoom > viewState.detail.maxZoom))
            ) {
              throw new ViewerInvariantError(
                'zoom_out_of_bounds',
                'Requested zoom is outside the image viewport bounds.',
              );
            }
            const sameTarget =
              action.target === undefined ||
              (Array.isArray(viewState.detail.target) &&
                action.target.length === viewState.detail.target.length &&
                action.target.every((value, index) => value === viewState.detail.target[index]));
            const sameZoom = action.zoom === undefined || action.zoom === viewState.detail.zoom;
            return !sameTarget || !sameZoom;
          }
          default:
            return false;
        }
      },
      apply(action) {
        switch (action.type) {
          case 'image.set_channels': {
            const beforeActive = activeChannels;
            const beforeVisibility = channelVisibility;
            const beforeIsolated = isolatedChannel;
            const beforePreIsolation = preIsolationVisibility;
            const numbers = channelNumbers(action.channels);
            setActiveChannels(numbers);
            setChannelVisibility((previous) => {
              const next = { ...previous };
              numbers.forEach((number) => {
                if (next[number] === undefined) next[number] = true;
              });
              return next;
            });
            setIsolatedChannel(null);
            setPreIsolationVisibility(null);
            return {
              changed: true,
              undo: () => {
                setActiveChannels(beforeActive);
                setChannelVisibility(beforeVisibility);
                setIsolatedChannel(beforeIsolated);
                setPreIsolationVisibility(beforePreIsolation);
              },
            };
          }
          case 'image.set_channel_visibility': {
            const channel = channelFor(action.channel);
            const number = channel.channel_number;
            const before = channelVisibility[number] ?? true;
            setChannelVisibility((previous) => ({ ...previous, [number]: action.visible }));
            return {
              changed: true,
              undo: () => setChannelVisibility((previous) => ({ ...previous, [number]: before })),
            };
          }
          case 'image.isolate_channel': {
            const beforeVisibility = channelVisibility;
            const beforeIsolated = isolatedChannel;
            const beforePreIsolation = preIsolationVisibility;
            if (action.channel === null) {
              if (preIsolationVisibility) setChannelVisibility(preIsolationVisibility);
              setIsolatedChannel(null);
              setPreIsolationVisibility(null);
            } else {
              toggleIsolate(channelFor(action.channel).channel_number);
            }
            return {
              changed: true,
              undo: () => {
                setChannelVisibility(beforeVisibility);
                setIsolatedChannel(beforeIsolated);
                setPreIsolationVisibility(beforePreIsolation);
              },
            };
          }
          case 'image.set_contrast': {
            const channel = channelFor(action.channel);
            const number = channel.channel_number;
            const before = channelContrast[number] ?? [
              channel.contrast.defaultLower,
              channel.contrast.defaultUpper,
            ];
            setChannelContrast((previous) => ({ ...previous, [number]: action.range }));
            return {
              changed: true,
              undo: () => setChannelContrast((previous) => ({ ...previous, [number]: before })),
            };
          }
          case 'image.set_gamma': {
            const channel = channelFor(action.channel);
            const number = channel.channel_number;
            const before = channelGamma[number] ?? 1;
            setChannelGamma((previous) => ({ ...previous, [number]: action.gamma }));
            return {
              changed: true,
              undo: () => setChannelGamma((previous) => ({ ...previous, [number]: before })),
            };
          }
          case 'image.set_viewport': {
            const before = {
              target: viewState.detail.target as readonly number[] | undefined,
              zoom: viewState.detail.zoom as number | readonly number[] | undefined,
            };
            setDetailViewport({
              ...(action.target !== undefined ? { target: action.target } : {}),
              ...(action.zoom !== undefined ? { zoom: action.zoom } : {}),
            });
            return { changed: true, undo: () => setDetailViewport(before) };
          }
          default:
            return { changed: false };
        }
      },
      searchCapabilities(query) {
        return query.kind === 'image_channels'
          ? boundedSearch('image_channels', names, query.query, query.limit)
          : null;
      },
    };
  }, [
    activeChannels,
    channelContrast,
    channelGamma,
    channelVisibility,
    handleViewStateChange,
    isolatedChannel,
    loader,
    omeTiffConfig,
    preIsolationVisibility,
    setActiveChannels,
    setChannelContrast,
    setChannelGamma,
    setChannelVisibility,
    setIsolatedChannel,
    setPreIsolationVisibility,
    toggleIsolate,
    viewState,
    viewerSnapshot,
  ]);

  return viewerAdapter;
}
