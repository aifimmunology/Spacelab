type RGB = [number, number, number];

const key = ([r, g, b]: RGB) => `${r},${g},${b}`;

// Colors for markers being added, so each one is told apart from those already
// displayed. A marker keeps its user-picked color, or its default when that is a
// palette color, as long as no displayed marker has it; otherwise it takes the
// first free palette color. Defaults past the palette (an image's own omero
// color, usually white) are always replaced. Returns only the markers whose
// color changes, keyed by channel_number. `pinned` channels (their color was set in the
// manifest) are left alone even when it is white or repeats a displayed color.
export function colorsForAddedChannels(
  toAdd: number[],
  displayedColors: RGB[],
  defaults: Map<number, RGB>,
  overrides: Record<number, RGB>,
  palette: RGB[],
  pinned: ReadonlySet<number> = new Set(),
): Record<number, RGB> {
  const used = new Set(displayedColors.map(key));
  const inPalette = new Set(palette.map(key));
  const out: Record<number, RGB> = {};
  for (const n of toAdd) {
    const override = overrides[n];
    if (pinned.has(n) && !overrides[n]) continue;
    const def = defaults.get(n);
    const keep = override ?? (def && inPalette.has(key(def)) ? def : undefined);
    if (keep && !used.has(key(keep))) {
      used.add(key(keep));
      continue;
    }
    // More markers than palette colors only happens past viv's channel cap; cycle then.
    const color = palette.find((c) => !used.has(key(c))) ?? palette[used.size % palette.length];
    used.add(key(color));
    out[n] = color;
  }
  return out;
}
