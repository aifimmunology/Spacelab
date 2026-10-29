import { useEffect, useMemo, useRef, useState } from 'react';
import { LayerExtension } from '@deck.gl/core';

import { prefersReducedMotion } from '../ui/motion';

// "Sweep-in" for data layers: when a layer first shows (or its coloring changes),
// a glowing ring expands from the middle of the view, and everything inside it
// is drawn at full strength while everything outside waits, dimmed.
//
// It is all done in the fragment shader in screen space, driven by one uniform,
// so a sweep over a million cells costs the same as over ten: no attribute is
// regenerated, re-uploaded or duplicated (deck's own attribute `transitions`
// would allocate two extra per-vertex color buffers, ~160 MB at 1M polygons).
// At progress 1 the shader branch is skipped, so idle layers pay nothing.

export type RevealStyle = {
  duration: number;
  // Alpha of not-yet-reached fragments, so the new data is hinted at before the
  // ring arrives instead of blinking out.
  dim: number;
  // How far the ring's edge brightens toward white.
  glow: number;
};

const DEFAULT_STYLE: RevealStyle = { duration: 800, dim: 0.12, glow: 0.55 };

const uniformBlock = /* glsl */ `\
uniform revealUniforms {
  float progress;
  float aspect;
  float dim;
  float glow;
} reveal;
`;

const revealModule = {
  name: 'reveal',
  vs: `${uniformBlock}\nout vec2 reveal_ndc;\n`,
  fs: `${uniformBlock}\nin vec2 reveal_ndc;\n`,
  inject: {
    // Orthographic views keep w == 1, so this interpolates exactly across a primitive.
    'vs:DECKGL_FILTER_GL_POSITION': 'reveal_ndc = position.xy / position.w;',
    'fs:DECKGL_FILTER_COLOR': /* glsl */ `
    if (reveal.progress < 1.0) {
      const float EDGE = 0.14;
      float d = length(vec2(reveal_ndc.x * reveal.aspect, reveal_ndc.y));
      float front = reveal.progress * (length(vec2(reveal.aspect, 1.0)) + EDGE);
      float inside = 1.0 - smoothstep(front - EDGE * 0.5, front, d);
      float ring = smoothstep(front - EDGE, front - EDGE * 0.4, d) * (1.0 - smoothstep(front - EDGE * 0.4, front, d));
      color.rgb = mix(color.rgb, vec3(1.0), ring * reveal.glow);
      color.a *= mix(reveal.dim, 1.0, max(inside, ring));
    }
    `,
  },
  getUniforms: (opts: Record<string, number> = {}) => opts,
  uniformTypes: { progress: 'f32', aspect: 'f32', dim: 'f32', glow: 'f32' },
};

class RevealExtension extends LayerExtension {
  static extensionName = 'RevealExtension';
  static defaultProps = {
    revealProgress: 1,
    revealDim: DEFAULT_STYLE.dim,
    revealGlow: DEFAULT_STYLE.glow,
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
        dim: this.props.revealDim,
        glow: this.props.revealGlow,
      },
    });
  }
}

const REVEAL = new RevealExtension();

// Optional props a layer can carry to steer its sweep (spread into the layer's
// props; deck passes unknown props through untouched).
//   revealGroup:     layers sharing a group sweep together, and a new layer in an
//                    already-shown group doesn't restart it (e.g. finer zoom levels
//                    of one gene's points must not re-sweep on every zoom).
//   revealSignature: compared by identity; a change restarts the sweep — for
//                    recoloring a layer in place (same id, new colors).
export const revealProps = (opts: { group?: string; signature?: unknown }): object => ({
  revealGroup: opts.group,
  revealSignature: opts.signature,
});

type Tracked = { visible: boolean; signature: unknown; start: number };

// Smoothstep, not an ease-out: data sits mid-view, and an ease-out front would
// race across it in the first ~150ms before crawling to the empty corners.
const ease = (k: number) => k * k * (3 - 2 * k);

// Adds the reveal extension to every layer and sweeps in each group that newly
// appears, turns visible, or changes signature. Re-renders the caller once per
// frame only while a sweep is running. `style` overrides the default look, e.g.
// a gentler sweep where it would be distracting.
export function useRevealLayers(layers: any[], style?: Partial<RevealStyle>): any[] {
  const { duration, dim, glow } = { ...DEFAULT_STYLE, ...style };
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
    // A recolor landing early in a running sweep (e.g. expression values arriving
    // just after the mode switch) joins it rather than starting a second one.
    const recolored = !!prev && prev.signature !== g.signature && now - prev.start > duration / 2;
    const restart = g.visible && (!prev?.visible || recolored) && !reduced;
    tracked.set(key, {
      visible: g.visible,
      signature: g.signature,
      start: restart ? now : (prev?.start ?? -Infinity),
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
        revealProgress: ease(Math.max(0, k)),
        revealDim: dim,
        revealGlow: glow,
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
