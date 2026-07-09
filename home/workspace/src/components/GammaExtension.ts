import { LayerExtension } from '@deck.gl/core';

// Per-channel gamma correction for viv's MultiscaleImageLayer. viv has no native
// gamma, but its fragment shader exposes the hook
//   DECKGL_PROCESS_INTENSITY(inout float intensity, vec2 contrastLimits, int channelIndex)
// which runs per channel right after the raw texel is read. We inject into that
// hook to (1) apply the contrast-limits ramp ourselves — because when an extension
// defines this hook viv SKIPS its own default `apply_contrast_limits` injection —
// and then (2) apply gamma: intensity^(1/gamma).
//
// gamma > 1 brightens mid-tones, gamma < 1 darkens them, gamma == 1 is a no-op.
// The `gammas` array is aligned with the layer's `selections`/`colors`; it's
// padded to the shader's fixed 6-channel array with 1.0 (no-op) for unused slots.
//
// This targets the viv 0.18 extension API (luma.gl v8: GLSL uniform arrays +
// model.setUniforms), which is the version the app bundles (see
// merge_dependencies.js / home/workspace/package.json). apply_contrast_limits is
// defined by viv's core channel-intensity shader module, so it's in scope here.

const MAX_CHANNELS = 6;

const gammaModule = {
  name: 'gamma-module',
  fs: `uniform float gamma[${MAX_CHANNELS}];`,
  inject: {
    'fs:DECKGL_PROCESS_INTENSITY': `
      intensity = apply_contrast_limits(intensity, contrastLimits);
      intensity = pow(max(intensity, 0.0), 1.0 / max(gamma[channelIndex], 0.0001));
    `,
  },
};

const defaultProps = {
  // per-channel gamma, aligned with `selections`; null => all 1.0 (no-op)
  gammas: { type: 'array', value: null, compare: true },
};

export class GammaExtension extends LayerExtension {
  static extensionName = 'GammaExtension';
  static defaultProps = defaultProps;

  getShaders(this: any, extension: any) {
    return {
      ...super.getShaders(extension),
      modules: [gammaModule],
    };
  }

  draw(this: any) {
    const selections = this.props.selections || [];
    const src: number[] = this.props.gammas || selections.map(() => 1);
    const padded: number[] = [];
    for (let i = 0; i < MAX_CHANNELS; i++) {
      const g = i < selections.length ? src[i] : 1;
      padded.push(g && g > 0 ? g : 1);
    }
    this.state.model?.setUniforms({ gamma: padded });
  }
}
