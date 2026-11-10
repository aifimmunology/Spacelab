import { LayerExtension } from '@deck.gl/core';

import { prefersReducedMotion } from '../ui/motion';
import { FADE_S, fadeClock } from './fadeInPoints';

// Draws a uniform random share `thinKeep` of a layer's points, for the shared
// transcript budget (hlod/share.ts): a gene whose share is smaller than the
// levels it has loaded drops the rest on the GPU, so nothing is re-uploaded as
// the share changes. A point's keep value hashes its position, so it needs no
// attribute, and a point drawn at one share is still drawn at any larger one.
//
// The drawn share eases to a new keep over about FADE_S instead of jumping, so a
// budget change thins or fills a gene progressively rather than in one frame.

const uniformBlock = /* glsl */ `\
uniform thinUniforms {
  float keep;
} thin;
`;

const thinModule = {
  name: 'thin',
  vs: uniformBlock,
  inject: {
    'vs:DECKGL_FILTER_GL_POSITION': /* glsl */ `
    uvec2 thin_b = floatBitsToUint(geometry.worldPosition.xy);
    uint thin_h = thin_b.x ^ (thin_b.y * 0x9E3779B9u);
    thin_h ^= thin_h >> 16; thin_h *= 0x7FEB352Du;
    thin_h ^= thin_h >> 15; thin_h *= 0x846CA68Bu;
    thin_h ^= thin_h >> 16;
    // Past the far plane: clipped before rasterizing.
    if (float(thin_h >> 8) / 16777216.0 >= thin.keep) position = vec4(0.0, 0.0, 2.0, 1.0);
    `,
  },
  getUniforms: (opts: Record<string, number> = {}) => opts,
  uniformTypes: { keep: 'f32' },
};

const REDUCED = prefersReducedMotion();
// Exponential easing: ~95% of the way there after FADE_S.
const TAU = FADE_S / 3;

class ThinExtension extends LayerExtension {
  static extensionName = 'ThinExtension';
  static defaultProps = { thinKeep: 1 };

  getShaders() {
    return { modules: [thinModule] };
  }

  draw(this: any) {
    const target = this.props.thinKeep;
    const now = fadeClock();
    const s = this.state;
    // A new layer starts at its keep; later changes ease toward it.
    let keep = s.thinShown ?? target;
    if (REDUCED) keep = target;
    else if (keep !== target) {
      keep += (target - keep) * (1 - Math.exp(-(now - s.thinAt) / TAU));
      if (Math.abs(target - keep) < 0.002) keep = target;
      else this.setNeedsRedraw();
    }
    s.thinShown = keep;
    s.thinAt = now;
    this.setShaderModuleProps({ thin: { keep } });
  }
}

export const THIN = new ThinExtension();
