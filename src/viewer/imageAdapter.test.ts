import { describe, expect, it } from 'vitest';

import type { Channel } from '../config/types';
import { selectContextChannels } from './imageAdapter';

const channel = (number: number): Channel =>
  ({
    channel_number: number,
    channel_name: `Channel ${number}`,
  }) as Channel;

describe('selectContextChannels', () => {
  it('keeps active late-index channels in the bounded live snapshot', () => {
    const selected = selectContextChannels(
      Array.from({ length: 64 }, (_, number) => channel(number)),
      [47, 63],
    );

    expect(selected).toHaveLength(32);
    expect(selected.slice(0, 2).map((item) => item.channel_number)).toEqual([47, 63]);
    expect(selected.map((item) => item.channel_number)).toContain(63);
  });
});
