import type { Channel } from '../config/types';

// Data prep splits an RGB image (post-Xenium H&E, say) into three single-band
// channels labelled "<name>_R", "<name>_G" and "<name>_B". The bands only mean
// anything viewed together, so the "add marker" picker offers a complete triple
// as ONE "<name>" option that pulls in all three at once.
const RGB_BANDS = ['R', 'G', 'B'] as const;
// Underscore is what merge_post_xenium.py actually writes (f"{rname}_{band}");
// whitespace is accepted too so hand-edited labels like "H&E R" still group.
const RGB_BAND_LABEL = /^(.+?)[\s_]+([RGB])$/;

export interface ChannelOption {
  label: string; // what the picker shows
  channels: number[]; // channel_numbers this option adds — 3 for an RGB triple
}

// Collapses complete "<name> R/G/B" triples into one option each and leaves every
// other channel as its own single-channel option. Options keep the order the
// channels arrive in, a triple taking the position of its first band. An
// incomplete triple (say R and G but no B) is NOT a group — those bands stay
// individually selectable.
export function buildChannelOptions(channels: Channel[]): ChannelOption[] {
  // name -> band letter -> channel_number
  const bandsByName = new Map<string, Map<string, number>>();
  for (const ch of channels) {
    const match = RGB_BAND_LABEL.exec(ch.channel_name);
    if (!match) continue;
    const [, name, band] = match;
    const bands = bandsByName.get(name) ?? new Map<string, number>();
    // Duplicate band labels: the first one wins, so a triple stays a triple and
    // the extras fall through to single options below.
    if (!bands.has(band)) bands.set(band, ch.channel_number);
    bandsByName.set(name, bands);
  }

  const groups = new Map<string, number[]>();
  for (const [name, bands] of bandsByName) {
    if (RGB_BANDS.every((band) => bands.has(band))) {
      groups.set(
        name,
        RGB_BANDS.map((band) => bands.get(band) as number),
      );
    }
  }

  const options: ChannelOption[] = [];
  const emitted = new Set<string>();
  for (const ch of channels) {
    const name = RGB_BAND_LABEL.exec(ch.channel_name)?.[1];
    const group = name === undefined ? undefined : groups.get(name);
    if (name !== undefined && group?.includes(ch.channel_number)) {
      if (emitted.has(name)) continue; // already emitted by an earlier band
      emitted.add(name);
      options.push({ label: name, channels: group });
    } else {
      options.push({ label: ch.channel_name, channels: [ch.channel_number] });
    }
  }
  return options;
}
