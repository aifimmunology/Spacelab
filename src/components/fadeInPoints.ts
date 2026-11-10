import { LayerExtension } from '@deck.gl/core';

import { prefersReducedMotion } from '../ui/motion';

// Per-point fade-in for transcript points streamed in on zoom and pan: each
// point carries the time it first became drawable, and the shader fades it up
// (and grows it from a dot) over FADE_S from then. Points already on screen keep
// their old time, so a level's buffer being rebuilt never flickers them. A level
// hidden on zoom-out fades back down from `fadeHiddenAt` the same way.
//
// Only a per-frame time uniform changes while points are fading; the layer
// requests its own redraws until the last one settles, so React never re-renders.

export const FADE_S = 0.45;

// Seconds since page load: small enough to stay precise in a float32 attribute.
export const fadeClock = () => performance.now() / 1000;

// fadeHiddenAt for a layer that isn't fading out.
export const NOT_HIDING = 1e9;

const uniformBlock = /* glsl */ `\
uniform fadeInUniforms {
  float time;
  float duration;
  float shownAt;
  float hiddenAt;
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
    fadeIn_k = min(
      clamp((fadeIn.time - fadeIn_birth) / fadeIn.duration, 0.0, 1.0),
      1.0 - clamp((fadeIn.time - fadeIn.hiddenAt) / fadeIn.duration, 0.0, 1.0)
    );
    `,
    // A slight grow, without overshoot: with many genes streaming at once a
    // bouncier entrance makes the whole view churn.
    'vs:DECKGL_FILTER_SIZE': /* glsl */ `
    size *= mix(0.6, 1.0, 1.0 - pow(1.0 - fadeIn_k, 3.0));
    `,
    'fs:DECKGL_FILTER_COLOR': 'color.a *= smoothstep(0.0, 1.0, fadeIn_k);',
  },
  getUniforms: (opts: Record<string, number> = {}) => opts,
  uniformTypes: { time: 'f32', duration: 'f32', shownAt: 'f32', hiddenAt: 'f32' },
};

const REDUCED = prefersReducedMotion();

class FadeInExtension extends LayerExtension {
  static extensionName = 'FadeInExtension';
  static defaultProps = {
    // Per point; binary data passes it as data.attributes.getFadeBirth.
    getFadeBirth: { type: 'accessor', value: 0 },
    // When the whole layer last turned visible (seconds, fadeClock).
    fadeShownAt: 0,
    // When the layer started fading out (seconds, fadeClock), or NOT_HIDING.
    fadeHiddenAt: NOT_HIDING,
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
        hiddenAt: this.props.fadeHiddenAt,
      },
    });
    if (!REDUCED && time < this.props.fadeUntil) this.setNeedsRedraw();
  }
}

export const FADE_IN = new FadeInExtension();
