import { describe, expect, it } from 'vitest';

import { colorsForAddedChannels } from './channelColors';

type RGB = [number, number, number];
const BLUE: RGB = [0, 0, 255];
const GREEN: RGB = [0, 255, 0];
const RED: RGB = [255, 0, 0];
const WHITE: RGB = [255, 255, 255];
const ORANGE: RGB = [255, 128, 0];
const PALETTE = [BLUE, GREEN, RED];

describe('colorsForAddedChannels', () => {
  it('replaces a white (non-palette) default with the first free palette color', () => {
    const defaults = new Map<number, RGB>([[7, WHITE]]);
    expect(colorsForAddedChannels([7], [BLUE], defaults, {}, PALETTE)).toEqual({ 7: GREEN });
  });

  it('gives several new markers different colors', () => {
    const defaults = new Map<number, RGB>([
      [7, WHITE],
      [8, WHITE],
    ]);
    expect(colorsForAddedChannels([7, 8], [], defaults, {}, PALETTE)).toEqual({
      7: BLUE,
      8: GREEN,
    });
  });

  it('keeps a free palette default and a free user-picked color', () => {
    const defaults = new Map<number, RGB>([
      [1, GREEN],
      [2, WHITE],
    ]);
    expect(colorsForAddedChannels([1, 2], [BLUE], defaults, { 2: ORANGE }, PALETTE)).toEqual({});
  });

  it('reassigns a color that a displayed marker already has', () => {
    const defaults = new Map<number, RGB>([[1, BLUE]]);
    expect(colorsForAddedChannels([1], [BLUE], defaults, {}, PALETTE)).toEqual({ 1: GREEN });
    expect(colorsForAddedChannels([1], [ORANGE], defaults, { 1: ORANGE }, PALETTE)).toEqual({
      1: BLUE,
    });
  });

  it('leaves a pinned (manifest) color alone, even white or already displayed', () => {
    const defaults = new Map<number, RGB>([
      [1, WHITE],
      [2, WHITE],
    ]);
    expect(colorsForAddedChannels([1, 2], [WHITE], defaults, {}, PALETTE, new Set([1, 2]))).toEqual(
      {},
    );
  });

  it('still lets a user pick override a pinned color', () => {
    const defaults = new Map<number, RGB>([[1, WHITE]]);
    expect(
      colorsForAddedChannels([1], [ORANGE], defaults, { 1: ORANGE }, PALETTE, new Set([1])),
    ).toEqual({ 1: BLUE });
  });
});
