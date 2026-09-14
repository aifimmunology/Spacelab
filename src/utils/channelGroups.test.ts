import { describe, it, expect } from 'vitest';
import type { Channel } from '../config/types';
import { buildChannelOptions } from './channelGroups';

// Only channel_number / channel_name matter here; the rest is filler.
const ch = (channel_number: number, channel_name: string): Channel => ({
  channel_number,
  channel_name,
  color: [255, 255, 255],
  contrast: { min: 0, max: 255, defaultLower: 0, defaultUpper: 255 },
});

describe('buildChannelOptions', () => {
  it('leaves plain channels as single-channel options, in order', () => {
    expect(buildChannelOptions([ch(0, 'DAPI'), ch(1, 'CD45')])).toEqual([
      { label: 'DAPI', channels: [0] },
      { label: 'CD45', channels: [1] },
    ]);
  });

  it('collapses an "<name> R/G/B" triple into one option', () => {
    const options = buildChannelOptions([
      ch(0, 'DAPI'),
      ch(35, 'H&E R'),
      ch(36, 'H&E G'),
      ch(37, 'H&E B'),
    ]);
    expect(options).toEqual([
      { label: 'DAPI', channels: [0] },
      { label: 'H&E', channels: [35, 36, 37] },
    ]);
  });

  it('orders a group R, G, B regardless of the channel order in the data', () => {
    const options = buildChannelOptions([ch(2, 'H&E B'), ch(0, 'H&E G'), ch(1, 'H&E R')]);
    expect(options).toEqual([{ label: 'H&E', channels: [1, 0, 2] }]);
  });

  it('groups every complete triple independently', () => {
    const options = buildChannelOptions([
      ch(0, 'H&E R'),
      ch(1, 'IF R'),
      ch(2, 'H&E G'),
      ch(3, 'IF G'),
      ch(4, 'H&E B'),
      ch(5, 'IF B'),
    ]);
    expect(options).toEqual([
      { label: 'H&E', channels: [0, 2, 4] },
      { label: 'IF', channels: [1, 3, 5] },
    ]);
  });

  it('leaves an incomplete triple as separate channels', () => {
    expect(buildChannelOptions([ch(0, 'H&E R'), ch(1, 'H&E G')])).toEqual([
      { label: 'H&E R', channels: [0] },
      { label: 'H&E G', channels: [1] },
    ]);
  });

  it('does not group a lone band-suffixed marker', () => {
    expect(buildChannelOptions([ch(0, 'PD-1'), ch(1, 'CD45 R')])).toEqual([
      { label: 'PD-1', channels: [0] },
      { label: 'CD45 R', channels: [1] },
    ]);
  });

  it('keeps a duplicate band selectable on its own', () => {
    const options = buildChannelOptions([
      ch(0, 'H&E R'),
      ch(1, 'H&E G'),
      ch(2, 'H&E B'),
      ch(3, 'H&E R'),
    ]);
    expect(options).toEqual([
      { label: 'H&E', channels: [0, 1, 2] },
      { label: 'H&E R', channels: [3] },
    ]);
  });

  it('is case sensitive about band suffixes', () => {
    expect(buildChannelOptions([ch(0, 'H&E r'), ch(1, 'H&E g'), ch(2, 'H&E b')])).toEqual([
      { label: 'H&E r', channels: [0] },
      { label: 'H&E g', channels: [1] },
      { label: 'H&E b', channels: [2] },
    ]);
  });

  it('returns nothing for no channels', () => {
    expect(buildChannelOptions([])).toEqual([]);
  });
});
