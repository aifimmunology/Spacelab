import type { Channel } from '../config/types';

// A tissue's manifest can name its own groups with `channelGroups`
// ({ "Brightfield": ["T1_BFMono", "T2_BFMono", "T3_BFMono"] }): each lists exact channel labels
// that the picker offers as ONE option adding them all. That covers anything the R/G/B naming
// below can't, and it never depends on how channels happen to be named.
//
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
export function buildChannelOptions(
  channels: Channel[],
  manifestGroups?: Record<string, string[]>,
): ChannelOption[] {
  const named = manifestChannelGroups(channels, manifestGroups);
  const grouped = new Set(named.flatMap((g) => g.channels));
  const rest = channels.filter((ch) => !grouped.has(ch.channel_number));
  const options = [...named, ...buildRgbOptions(rest)];
  // Keep the arrival order: a group takes the position of its first channel.
  const order = new Map(channels.map((ch, i) => [ch.channel_number, i]));
  const first = (o: ChannelOption) => Math.min(...o.channels.map((n) => order.get(n) ?? 0));
  return options.sort((a, b) => first(a) - first(b));
}

// Manifest groups resolved against the tissue's channels. Unknown labels are dropped, a channel
// belongs to the first group that names it, and a group left with fewer than two channels isn't a
// group (its channels stay individually selectable).
function manifestChannelGroups(
  channels: Channel[],
  manifestGroups?: Record<string, string[]>,
): ChannelOption[] {
  if (!manifestGroups) return [];
  const byLabel = new Map(channels.map((ch) => [ch.channel_name, ch.channel_number]));
  const taken = new Set<number>();
  const out: ChannelOption[] = [];
  for (const [label, names] of Object.entries(manifestGroups)) {
    if (!Array.isArray(names)) continue;
    const numbers: number[] = [];
    for (const name of names) {
      const n = byLabel.get(name);
      if (n !== undefined && !taken.has(n) && !numbers.includes(n)) numbers.push(n);
    }
    if (numbers.length < 2) continue;
    for (const n of numbers) taken.add(n);
    out.push({ label, channels: numbers });
  }
  return out;
}

function buildRgbOptions(channels: Channel[]): ChannelOption[] {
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
