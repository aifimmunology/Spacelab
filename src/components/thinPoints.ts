import { LayerExtension } from '@deck.gl/core';

import { prefersReducedMotion } from '../ui/motion';
import { FADE_S, fadeClock } from './fadeInPoints';

// Draws a uniform random share `thinKeep` of a layer's points, for the shared
// transcript budget (hlod/share.ts): a gene whose share is smaller than the
// levels it has loaded drops the rest on the GPU, so nothing is re-uploaded as
// the share changes. A point's keep value hashes its position, so it needs no
// attribute, and a point drawn at one share is still drawn at any larger one.
//
// A new share cross-fades over FADE_S, like points streamed in (fadeInPoints):
// the points it adds fade in together and the ones it drops fade out together.
// Sweeping the share instead would uncover them one by one in hash order.

const uniformBlock = /* glsl */ `\
uniform thinUniforms {
  float keep;
  float prevKeep;
  float changedAt;
  float time;
  float duration;
} thin;
`;

const thinModule = {
  name: 'thin',
  vs: `${uniformBlock}
out float thin_a;
`,
  fs: `${uniformBlock}
in float thin_a;
`,
  inject: {
    'vs:DECKGL_FILTER_GL_POSITION': /* glsl */ `
    uvec2 thin_b = floatBitsToUint(geometry.worldPosition.xy);
    uint thin_h = thin_b.x ^ (thin_b.y * 0x9E3779B9u);
    thin_h ^= thin_h >> 16; thin_h *= 0x7FEB352Du;
    thin_h ^= thin_h >> 15; thin_h *= 0x846CA68Bu;
    thin_h ^= thin_h >> 16;
    float thin_r = float(thin_h >> 8) / 16777216.0;
    float thin_t = clamp((thin.time - thin.changedAt) / thin.duration, 0.0, 1.0);
    bool thin_now = thin_r < thin.keep;
    bool thin_before = thin_r < thin.prevKeep;
    thin_a = thin_now ? (thin_before ? 1.0 : thin_t) : (thin_before ? 1.0 - thin_t : 0.0);
    // Past the far plane: clipped before rasterizing.
    if (thin_a <= 0.0) position = vec4(0.0, 0.0, 2.0, 1.0);
    `,
    'fs:DECKGL_FILTER_COLOR': 'color.a *= smoothstep(0.0, 1.0, thin_a);',
  },
  getUniforms: (opts: Record<string, number> = {}) => opts,
  uniformTypes: {
    keep: 'f32',
    prevKeep: 'f32',
    changedAt: 'f32',
    time: 'f32',
    duration: 'f32',
  },
};

const REDUCED = prefersReducedMotion();

class ThinExtension extends LayerExtension {
  static extensionName = 'ThinExtension';
  static defaultProps = { thinKeep: 1 };

  getShaders() {
    return { modules: [thinModule] };
  }

  draw(this: any) {
    const keep = this.props.thinKeep;
    const time = fadeClock();
    const s = this.state;
    // A new layer starts at its keep; a later change cross-fades from the last one.
    if (s.thinKeep === undefined) {
      s.thinPrev = keep;
      s.thinChangedAt = -FADE_S;
    } else if (s.thinKeep !== keep) {
      s.thinPrev = s.thinKeep;
      s.thinChangedAt = time;
    }
    s.thinKeep = keep;
    const duration = REDUCED ? 1e-4 : FADE_S;
    if (time < s.thinChangedAt + duration) this.setNeedsRedraw();
    this.setShaderModuleProps({
      thin: { keep, prevKeep: s.thinPrev, changedAt: s.thinChangedAt, time, duration },
    });
  }
}

export const THIN = new ThinExtension();
