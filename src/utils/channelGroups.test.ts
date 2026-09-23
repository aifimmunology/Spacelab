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

  // merge_post_xenium.py names a round's bands f"{round}_{band}", so the
  // underscore form is what real converted data carries.
  it('collapses a "<name>_R/G/B" triple into one option', () => {
    const options = buildChannelOptions([
      ch(0, 'DAPI'),
      ch(35, 'HE_R'),
      ch(36, 'HE_G'),
      ch(37, 'HE_B'),
    ]);
    expect(options).toEqual([
      { label: 'DAPI', channels: [0] },
      { label: 'HE', channels: [35, 36, 37] },
    ]);
  });

  it('collapses a whitespace-separated triple too', () => {
    const options = buildChannelOptions([ch(0, 'H&E R'), ch(1, 'H&E G'), ch(2, 'H&E B')]);
    expect(options).toEqual([{ label: 'H&E', channels: [0, 1, 2] }]);
  });

  it('groups the tail of a real post-Xenium H&E conversion', () => {
    const options = buildChannelOptions([
      ch(33, 'CD45'),
      ch(34, 'E-Cadherin'),
      ch(35, 'HE_R'),
      ch(36, 'HE_G'),
      ch(37, 'HE_B'),
    ]);
    expect(options).toEqual([
      { label: 'CD45', channels: [33] },
      { label: 'E-Cadherin', channels: [34] },
      { label: 'HE', channels: [35, 36, 37] },
    ]);
  });

  it('orders a group R, G, B regardless of the channel order in the data', () => {
    const options = buildChannelOptions([ch(2, 'HE_B'), ch(0, 'HE_G'), ch(1, 'HE_R')]);
    expect(options).toEqual([{ label: 'HE', channels: [1, 0, 2] }]);
  });

  it('groups every complete triple independently', () => {
    const options = buildChannelOptions([
      ch(0, 'HE_R'),
      ch(1, 'IF_R'),
      ch(2, 'HE_G'),
      ch(3, 'IF_G'),
      ch(4, 'HE_B'),
      ch(5, 'IF_B'),
    ]);
    expect(options).toEqual([
      { label: 'HE', channels: [0, 2, 4] },
      { label: 'IF', channels: [1, 3, 5] },
    ]);
  });

  it('leaves an incomplete triple as separate channels', () => {
    expect(buildChannelOptions([ch(0, 'HE_R'), ch(1, 'HE_G')])).toEqual([
      { label: 'HE_R', channels: [0] },
      { label: 'HE_G', channels: [1] },
    ]);
  });

  it('does not group a lone band-suffixed marker', () => {
    expect(buildChannelOptions([ch(0, 'PD-1'), ch(1, 'CD45_R')])).toEqual([
      { label: 'PD-1', channels: [0] },
      { label: 'CD45_R', channels: [1] },
    ]);
  });

  it('keeps a duplicate band selectable on its own', () => {
    const options = buildChannelOptions([
      ch(0, 'HE_R'),
      ch(1, 'HE_G'),
      ch(2, 'HE_B'),
      ch(3, 'HE_R'),
    ]);
    expect(options).toEqual([
      { label: 'HE', channels: [0, 1, 2] },
      { label: 'HE_R', channels: [3] },
    ]);
  });

  it('is case sensitive about band suffixes', () => {
    expect(buildChannelOptions([ch(0, 'HE_r'), ch(1, 'HE_g'), ch(2, 'HE_b')])).toEqual([
      { label: 'HE_r', channels: [0] },
      { label: 'HE_g', channels: [1] },
      { label: 'HE_b', channels: [2] },
    ]);
  });

  it('returns nothing for no channels', () => {
    expect(buildChannelOptions([])).toEqual([]);
  });
});
