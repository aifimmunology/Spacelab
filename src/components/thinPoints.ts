import { LayerExtension } from '@deck.gl/core';

// Draws a uniform random share `thinKeep` of a layer's points, for the shared
// transcript budget (hlod/share.ts): a gene whose share is smaller than the
// levels it has loaded drops the rest on the GPU, so nothing is re-uploaded as
// the share changes. A point's keep value hashes its position, so it needs no
// attribute, and a point drawn at one share is still drawn at any larger one.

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

class ThinExtension extends LayerExtension {
  static extensionName = 'ThinExtension';
  static defaultProps = { thinKeep: 1 };

  getShaders() {
    return { modules: [thinModule] };
  }

  draw(this: any) {
    this.setShaderModuleProps({ thin: { keep: this.props.thinKeep } });
  }
}

export const THIN = new ThinExtension();
