import { LayerExtension } from '@deck.gl/core';

import { prefersReducedMotion } from '../ui/motion';

// Per-point fade-in for transcript points streamed in on zoom and pan: each
// point carries the time it first became drawable, and the shader fades it up
// (and grows it from a dot) over FADE_S from then. Points already on screen keep
// their old time, so a level's buffer being rebuilt never flickers them.
//
// Only a per-frame time uniform changes while points are fading; the layer
// requests its own redraws until the last one settles, so React never re-renders.

export const FADE_S = 0.45;

// Seconds since page load: small enough to stay precise in a float32 attribute.
export const fadeClock = () => performance.now() / 1000;

const uniformBlock = /* glsl */ `\
uniform fadeInUniforms {
  float time;
  float duration;
  float shownAt;
} fadeIn;
`;

const fadeInModule = {
  name: 'fadeIn',
  vs: `${uniformBlock}
in float instanceFadeBirths;
out float fadeIn_k;
`,
  fs: `${uniformBlock}
in float fadeIn_k;
`,
  inject: {
    'vs:#main-start': /* glsl */ `
    float fadeIn_birth = max(instanceFadeBirths, fadeIn.shownAt);
    fadeIn_k = clamp((fadeIn.time - fadeIn_birth) / fadeIn.duration, 0.0, 1.0);
    `,
    // Grow from a dot with a little overshoot, so points land rather than appear.
    'vs:DECKGL_FILTER_SIZE': /* glsl */ `
    float fadeIn_e = 1.0 - pow(1.0 - fadeIn_k, 3.0);
    size *= mix(0.3, 1.0, fadeIn_e) + 0.15 * sin(3.14159 * fadeIn_e);
    `,
    'fs:DECKGL_FILTER_COLOR': 'color.a *= smoothstep(0.0, 1.0, fadeIn_k);',
  },
  getUniforms: (opts: Record<string, number> = {}) => opts,
  uniformTypes: { time: 'f32', duration: 'f32', shownAt: 'f32' },
};

const REDUCED = prefersReducedMotion();

class FadeInExtension extends LayerExtension {
  static extensionName = 'FadeInExtension';
  static defaultProps = {
    // Per point; binary data passes it as data.attributes.getFadeBirth.
    getFadeBirth: { type: 'accessor', value: 0 },
    // When the whole layer last turned visible (seconds, fadeClock).
    fadeShownAt: 0,
    // No point is still fading after this (seconds, fadeClock).
    fadeUntil: 0,
  };

  getShaders() {
    return { modules: [fadeInModule] };
  }

  initializeState(this: any) {
    this.getAttributeManager()?.add({
      instanceFadeBirths: { size: 1, stepMode: 'dynamic', accessor: 'getFadeBirth' },
    });
  }

  draw(this: any) {
    const time = fadeClock();
    this.setShaderModuleProps({
      fadeIn: {
        time,
        duration: REDUCED ? 1e-4 : FADE_S,
        shownAt: this.props.fadeShownAt,
      },
    });
    if (!REDUCED && time < this.props.fadeUntil) this.setNeedsRedraw();
  }
}

export const FADE_IN = new FadeInExtension();
