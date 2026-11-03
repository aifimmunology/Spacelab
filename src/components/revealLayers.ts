import { useEffect, useMemo, useRef, useState } from 'react';
import { LayerExtension } from '@deck.gl/core';

import { prefersReducedMotion } from '../ui/motion';

// Pop-in for data layers: when a layer first shows (or its coloring changes),
// each cell, polygon or point fades up and settles into its full size, starting a
// little earlier near the middle of the view so the data flows in outward rather
// than appearing all at once. No glow and no ring: just the data arriving.
//
// It runs in the shaders, driven by one uniform, so a pop-in over a million cells
// costs the same as over ten: no attribute is regenerated, re-uploaded or
// duplicated (deck's own attribute `transitions` would allocate two extra
// per-vertex color buffers, ~160 MB at 1M polygons). At progress 1 the branches
// are skipped, so idle layers pay nothing.

export type RevealStyle = {
  duration: number;
  // Where a recolored layer starts (alpha, size): it eases up from partly shown
  // rather than vanishing first. First appearances start from nothing.
  recolorAlpha: number;
  recolorScale: number;
};

const DEFAULT_STYLE: RevealStyle = { duration: 650, recolorAlpha: 0.35, recolorScale: 0.85 };

// Start of a fresh appearance: invisible, points at 40% of their size.
const APPEAR_ALPHA = 0;
const APPEAR_SCALE = 0.4;

const uniformBlock = /* glsl */ `\
uniform revealUniforms {
  float progress;
  float aspect;
  float alphaFrom;
  float scaleFrom;
} reveal;
`;

// Each element's own 0..1 progress: those farther from the view's centre start up
// to STAGGER later, and every one takes the remaining (1 - STAGGER) to finish.
const localProgress = /* glsl */ `
float reveal_local(vec4 clip) {
  const float STAGGER = 0.35;
  vec2 ndc = clip.xy / clip.w;
  float d = length(vec2(ndc.x * reveal.aspect, ndc.y)) / length(vec2(reveal.aspect, 1.0));
  return clamp((reveal.progress - STAGGER * min(d, 1.0)) / (1.0 - STAGGER), 0.0, 1.0);
}
`;

const revealModule = {
  name: 'reveal',
  vs: `${uniformBlock}${localProgress}\nout float reveal_k;\n`,
  fs: `${uniformBlock}\nin float reveal_k;\n`,
  inject: {
    'vs:DECKGL_FILTER_GL_POSITION': /* glsl */ `
    reveal_k = reveal.progress < 1.0 ? reveal_local(position) : 1.0;
    `,
    // Points (and outline widths) settle into size with a slight overshoot. This
    // hook runs before the position is final in some layers, so it projects the
    // element's own world position instead.
    'vs:DECKGL_FILTER_SIZE': /* glsl */ `
    if (reveal.progress < 1.0) {
      vec4 reveal_clip = project_common_position_to_clipspace(vec4(project_position(geometry.worldPosition), 1.0));
      float k = reveal_local(reveal_clip);
      float back = 1.0 + 1.7 * pow(k - 1.0, 3.0) + 0.7 * pow(k - 1.0, 2.0);
      size *= mix(reveal.scaleFrom, 1.0, back);
    }
    `,
    'fs:DECKGL_FILTER_COLOR': /* glsl */ `
    if (reveal.progress < 1.0) {
      color.a *= mix(reveal.alphaFrom, 1.0, smoothstep(0.0, 1.0, reveal_k));
    }
    `,
  },
  getUniforms: (opts: Record<string, number> = {}) => opts,
  uniformTypes: { progress: 'f32', aspect: 'f32', alphaFrom: 'f32', scaleFrom: 'f32' },
};

class RevealExtension extends LayerExtension {
  static extensionName = 'RevealExtension';
  static defaultProps = {
    revealProgress: 1,
    revealAlphaFrom: APPEAR_ALPHA,
    revealScaleFrom: APPEAR_SCALE,
  };

  getShaders() {
    return { modules: [revealModule] };
  }

  draw(this: any, params: any) {
    const { viewport } = params.context;
    // The picking pass encodes object ids in the color; leave it untouched.
    const picking = params.shaderModuleProps?.picking?.isActive;
    this.setShaderModuleProps({
      reveal: {
        progress: picking ? 1 : Math.min(1, Math.max(0, this.props.revealProgress ?? 1)),
        aspect: viewport.width / Math.max(1, viewport.height),
        alphaFrom: this.props.revealAlphaFrom,
        scaleFrom: this.props.revealScaleFrom,
      },
    });
  }
}

const REVEAL = new RevealExtension();

// Optional props a layer can carry to steer its pop-in (spread into the layer's
// props; deck passes unknown props through untouched).
//   revealGroup:     layers sharing a group pop in together, and a new layer in an
//                    already-shown group doesn't restart it (e.g. finer zoom levels
//                    of one gene's points must not re-pop on every zoom).
//   revealSignature: compared by identity; a change restarts the pop-in — for
//                    recoloring a layer in place (same id, new colors).
export const revealProps = (opts: { group?: string; signature?: unknown }): object => ({
  revealGroup: opts.group,
  revealSignature: opts.signature,
});

type Tracked = { visible: boolean; signature: unknown; start: number; recolor: boolean };

// Adds the reveal extension to every layer and pops in each group that newly
// appears, turns visible, or changes signature. Re-renders the caller once per
// frame only while a pop-in is running. `style` overrides the default timing and
// recolor strength, e.g. a gentler one where it would be distracting.
export function useRevealLayers(layers: any[], style?: Partial<RevealStyle>): any[] {
  const { duration, recolorAlpha, recolorScale } = { ...DEFAULT_STYLE, ...style };
  const trackedRef = useRef(new Map<string, Tracked>());
  // Idle (progress 1) clone of each input layer, so steady-state renders such as
  // panning don't re-clone hundreds of category layers.
  const idleRef = useRef(new WeakMap<object, any>());
  const [frame, setFrame] = useState(0);
  const reduced = useMemo(prefersReducedMotion, []);

  const now = performance.now();
  const tracked = trackedRef.current;
  const groups = new Map<string, { visible: boolean; signature: unknown }>();
  for (const layer of layers) {
    const key = layer.props.revealGroup ?? layer.id;
    const g = groups.get(key);
    const visible = layer.props.visible !== false;
    if (g) g.visible ||= visible;
    else groups.set(key, { visible, signature: layer.props.revealSignature });
  }
  for (const key of tracked.keys()) if (!groups.has(key)) tracked.delete(key);
  for (const [key, g] of groups) {
    const prev = tracked.get(key);
    const appeared = !prev?.visible;
    // A recolor landing early in a running pop-in (e.g. expression values arriving
    // just after the mode switch) joins it rather than starting a second one.
    const recolored = !!prev && prev.signature !== g.signature && now - prev.start > duration / 2;
    const restart = g.visible && (appeared || recolored) && !reduced;
    tracked.set(key, {
      visible: g.visible,
      signature: g.signature,
      start: restart ? now : (prev?.start ?? -Infinity),
      recolor: restart ? !appeared : (prev?.recolor ?? false),
    });
  }

  let animating = false;
  const out = layers.map((layer) => {
    const t = tracked.get(layer.props.revealGroup ?? layer.id);
    const k = t ? (now - t.start) / duration : 1;
    if (k < 1) {
      animating = true;
      return layer.clone({
        extensions: [...layer.props.extensions, REVEAL],
        // Linear: each element eases itself in the shader.
        revealProgress: Math.max(0, k),
        revealAlphaFrom: t?.recolor ? recolorAlpha : APPEAR_ALPHA,
        revealScaleFrom: t?.recolor ? recolorScale : APPEAR_SCALE,
      });
    }
    let idle = idleRef.current.get(layer);
    if (!idle) {
      idle = layer.clone({ extensions: [...layer.props.extensions, REVEAL] });
      idleRef.current.set(layer, idle);
    }
    return idle;
  });

  useEffect(() => {
    if (!animating) return;
    const raf = requestAnimationFrame(() => setFrame((f) => f + 1));
    return () => cancelAnimationFrame(raf);
  }, [animating, frame]);

  return out;
}
