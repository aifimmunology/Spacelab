// Transcripts from a Hilbert LOD points.zarr (src/hlod): the deck.gl-side
// adapter. One GeneScheduler per selected gene streams that gene's levels for
// the current view; this hook feeds them the view box (world -> the points'
// own units), splits the on-screen point budget across genes (evenly, or with
// `proportional` in proportion to their transcripts in view, hlod/share.ts), and hands
// TranscriptsLayer one stable Float32Array per gene and level. Deselected genes
// are parked (fetching stopped, cache kept) in an LRU of PARKED_GENES so
// switching back is free. Paired reads whole-gene data through
// hlodTranscripts.worker instead.

import { OrthographicViewport } from '@deck.gl/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { TranscriptsData, TranscriptsDropdownSelectionType } from '../config/types';
import { HlodStore } from '../hlod/store';
import { GeneScheduler } from '../hlod/scheduler';
import { type GenePlan, planShares } from '../hlod/share';
import type { Box } from '../hlod/types';
import type { HlodSource } from '../spatialdata/sidecars';
import { invert } from '../spatialdata/transforms';
import type { Affine2D } from '../utils/affine';
import { FADE_S, fadeClock, NOT_HIDING } from './fadeInPoints';

const PARKED_GENES = 3;
// Cached cells across every active and parked gene, split evenly between them.
const CACHE_BYTES = 256 * 1024 * 1024;
// Xenium's non-gene codewords; the store keeps them, the gene picker doesn't.
const CONTROL_PREFIXES = ['negcontrol', 'unassignedcodeword', 'deprecatedcodeword', 'intergenic'];

export interface HlodLevel {
  gene: string;
  level: number;
  positions: Float32Array; // [x, y, ...] in the points' units; see modelMatrix
  // Drawn: at the current depth, or hidden on zoom-out and still fading away.
  visible: boolean;
  keep: number; // share of the points to draw; see thinPoints.ts
  // Fade (see fadeInPoints.ts): when each point entered the buffer, when the
  // level last turned visible, when it started fading out (NOT_HIDING if it
  // isn't), and when the last of its points finishes fading.
  births: Float32Array | null;
  shownAt: number;
  hiddenAt: number;
  fadeUntil: number;
}

// The view's bounding box in the points' units.
const viewBox = (detail: any, toPoints: Affine2D): Box | null => {
  if (!detail || typeof window === 'undefined') return null;
  const viewport = new OrthographicViewport({
    ...detail,
    width: window.innerWidth,
    height: window.innerHeight,
  });
  const [minX, minY, maxX, maxY] = viewport.getBounds();
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [x, y] of [
    [minX, minY],
    [maxX, minY],
    [minX, maxY],
    [maxX, maxY],
  ]) {
    xs.push(toPoints.a * x + toPoints.b * y + toPoints.tx);
    ys.push(toPoints.c * x + toPoints.d * y + toPoints.ty);
  }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

// Column-major 4x4 for deck.gl's modelMatrix: points' units -> world pixels.
export const affineModelMatrix = (t: Affine2D): Float64Array =>
  // biome-ignore format: matrix layout
  new Float64Array([
    t.a, t.c, 0, 0,
    t.b, t.d, 0, 0,
    0, 0, 1, 0,
    t.tx, t.ty, 0, 1,
  ]);

const EMPTY_POSITIONS = new Float32Array(0);
const EMPTY_Q = new Uint8Array(0);

export const useHlodTranscripts = (
  source: HlodSource | null,
  uuid: string | null,
  selection: TranscriptsDropdownSelectionType,
  maxPoints: number,
  viewDetail: any,
  proportional = false,
) => {
  const [store, setStore] = useState<HlodStore | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const active = useRef(new Map<string, GeneScheduler>());
  const parked = useRef(new Map<string, GeneScheduler>()); // insertion order = LRU
  const lastBox = useRef<Box | null>(null);
  const frame = useRef<number | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const requests = useRef(
    new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>(),
  );
  const nextRequest = useRef(0);
  const fadeOutTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const storeRef = useRef<HlodStore | null>(null);
  const wanted = useRef(new Set<string>());
  const opening = useRef(new Set<string>()); // genes whose cell index is in flight
  storeRef.current = store;

  const url = uuid ? (source?.url ?? null) : null;
  const toWorld = source?.toWorld;
  const toPoints = useMemo(() => (toWorld ? invert(toWorld) : null), [toWorld]);

  // One re-render per frame however many fetches land in it.
  const bump = useCallback(() => {
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      setVersion((v) => v + 1);
    });
  }, []);

  useEffect(() => {
    setStore(null);
    setError(null);
    if (!url || !source) return;
    let cancelled = false;
    HlodStore.open(url, source.root)
      .then((s) => !cancelled && setStore(s))
      .catch((err) => {
        console.warn('hlod: could not open', url, err);
        if (!cancelled) setError('Failed to load transcripts');
      });

    const worker = new Worker(new URL('../workers/hlodTranscripts.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.postMessage({ type: 'OPEN', url, root: source.root, toWorld: source.toWorld });
    worker.onmessage = (e) => {
      const waiter = requests.current.get(e.data.requestId);
      if (!waiter) return;
      requests.current.delete(e.data.requestId);
      if (e.data.type === 'ERROR') waiter.reject(new Error(e.data.payload));
      else waiter.resolve(e.data);
    };
    workerRef.current = worker;

    const activeGenes = active.current;
    const parkedGenes = parked.current;
    const pending = requests.current;
    const openingGenes = opening.current;
    return () => {
      openingGenes.clear();
      cancelled = true;
      worker.terminate();
      workerRef.current = null;
      for (const w of pending.values()) w.reject(new Error('transcript store closed'));
      pending.clear();
      for (const s of [...activeGenes.values(), ...parkedGenes.values()]) s.dispose();
      activeGenes.clear();
      parkedGenes.clear();
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      if (fadeOutTimer.current) clearTimeout(fadeOutTimer.current);
      fadeOutTimer.current = null;
    };
  }, [url, source]);

  const ask = useCallback((msg: Record<string, unknown>): Promise<any> => {
    const worker = workerRef.current;
    if (!worker) return Promise.reject(new Error('Transcripts are not loaded'));
    const requestId = nextRequest.current++;
    return new Promise((resolve, reject) => {
      requests.current.set(requestId, { resolve, reject });
      worker.postMessage({ ...msg, requestId });
    });
  }, []);

  const geneId = useMemo(
    () => new Map<string, number>((store?.genes ?? []).map((g, i) => [g, i])),
    [store],
  );

  // Even split: each gene picks its own depth within an equal share and draws
  // every row it loads.
  const perGenePmax = Math.max(1, Math.floor(maxPoints / Math.max(1, selection.length)));

  // Proportional: one plan per view box for every active gene; each scheduler
  // asks for its own entry when its debounced update runs, and they all share
  // the box object.
  const budget = useRef(maxPoints);
  budget.current = maxPoints;
  const proportionalRef = useRef(proportional);
  proportionalRef.current = proportional;
  const planCache = useRef<{ view: Box; key: string; plans: Map<number, GenePlan> } | null>(null);
  const planFor = useCallback((view: Box, gene: number): GenePlan | undefined => {
    if (!proportionalRef.current) return undefined;
    const indexes = [...active.current.values()].map((s) => s.index);
    const key = `${budget.current}:${indexes.map((i) => i.gene).join(',')}`;
    const c = planCache.current;
    if (c?.view === view && c.key === key) return c.plans.get(gene);
    const s = storeRef.current;
    if (!s) return undefined;
    const plans = planShares(view, indexes, s.extent, budget.current);
    planCache.current = { view, key, plans };
    return plans.get(gene);
  }, []);
  // Adding or dropping a gene changes every gene's share.
  const replan = useCallback(() => {
    if (!lastBox.current) return;
    for (const s of active.current.values()) s.update(lastBox.current);
  }, []);

  const rebalance = useCallback(() => {
    const budget = Math.floor(CACHE_BYTES / Math.max(1, active.current.size + parked.current.size));
    for (const s of [...active.current.values(), ...parked.current.values()]) s.setBudget(budget);
  }, []);

  // Start, resume or park schedulers to match the selection.
  useEffect(() => {
    if (!store) return;
    const want = new Set(selection.map((s) => s.label).filter((g) => geneId.has(g)));
    wanted.current = want;
    for (const [gene, s] of active.current) {
      if (want.has(gene)) continue;
      s.suspend();
      active.current.delete(gene);
      parked.current.set(gene, s);
      while (parked.current.size > PARKED_GENES) {
        const [oldest, old] = parked.current.entries().next().value as [string, GeneScheduler];
        old.dispose();
        parked.current.delete(oldest);
      }
    }
    for (const gene of want) {
      if (active.current.has(gene) || opening.current.has(gene)) continue;
      const resumed = parked.current.get(gene);
      if (resumed) {
        parked.current.delete(gene);
        active.current.set(gene, resumed);
        resumed.setPmax(perGenePmax);
        continue;
      }
      opening.current.add(gene);
      store
        .geneIndex(geneId.get(gene)!)
        .then((index) => {
          // Deselected, or another tissue opened, while the index was in flight.
          if (storeRef.current !== store || !wanted.current.has(gene)) return;
          const plan = (view: Box) => planFor(view, index.gene);
          const s = new GeneScheduler(
            store,
            index,
            store.extent,
            { Pmax: perGenePmax, plan },
            bump,
          );
          active.current.set(gene, s);
          rebalance();
          replan();
          s.start().catch((err) => console.warn(`hlod: level 0 of ${gene} failed`, err));
        })
        .catch((err) => console.warn(`hlod: index of ${gene} failed`, err))
        .finally(() => {
          if (storeRef.current === store) opening.current.delete(gene);
        });
    }
    rebalance();
    replan();
    bump();
  }, [store, selection, geneId, perGenePmax, bump, rebalance, replan, planFor]);

  useEffect(() => {
    void proportional;
    void maxPoints;
    for (const s of active.current.values()) s.setPmax(perGenePmax);
    replan();
  }, [perGenePmax, maxPoints, proportional, replan]);

  useEffect(() => {
    if (!store || !toPoints) return;
    const box = viewBox(viewDetail, toPoints);
    if (!box) return;
    lastBox.current = box;
    for (const s of active.current.values()) s.update(box);
  }, [store, viewDetail, toPoints]);

  // Pan-end / zoom-end: skip the debounce.
  const flush = useCallback(() => {
    for (const s of active.current.values()) s.flush();
  }, []);

  const loadPairedDensity = useCallback(
    async (gene: string, gridSize: number, capMax: number, targetMax: number) => {
      const id = geneId.get(gene);
      if (id === undefined) throw new Error(`${gene} is not in the transcript store`);
      const r = await ask({ type: 'DENSITY', gene: id, gridSize, capMax, targetMax });
      return { polygons: r.polygons as Uint32Array, counts: r.counts as Uint8Array };
    },
    [geneId, ask],
  );

  // Every transcript of `gene` inside a world-space box, read from the store
  // (the drawn points are only a sample of it).
  const loadRegion = useCallback(
    async (gene: string, box: Box): Promise<Float32Array> => {
      const id = geneId.get(gene);
      if (id === undefined) throw new Error(`${gene} is not in the transcript store`);
      const r = await ask({ type: 'REGION', gene: id, box });
      return r.positions as Float32Array;
    },
    [geneId, ask],
  );

  // A deeper level hidden on zoom-out keeps its buffer, so zooming back in shows
  // it whole: the time it turned visible fades it in, and the time it turned
  // hidden fades it out. Keyed `gene:level`.
  const shownRef = useRef(
    new Map<string, { visible: boolean; shownAt: number; hiddenAt: number }>(),
  );

  // `version` is the change signal: the schedulers mutate in place.
  const levels = useMemo<HlodLevel[]>(() => {
    void version;
    const out: HlodLevel[] = [];
    const now = fadeClock();
    const shown = shownRef.current;
    const seen = new Set<string>();
    let fadeOutEnds = 0;
    for (const { label } of selection) {
      const s = active.current.get(label);
      if (!s) continue;
      for (let d = 0; d <= s.index.Dmax; d++) {
        const positions = s.levelData(d);
        if (!positions.length) continue;
        const visible = d <= s.currentDepth;
        const key = `${label}:${d}`;
        seen.add(key);
        const prev = shown.get(key);
        // First sight is covered by the points' own entry times (or, for level 0,
        // the gene's sweep-in); only a hidden -> visible flip fades the level. One
        // shown again mid fade-out picks up from how faded it already is.
        let shownAt = prev?.shownAt ?? 0;
        let hiddenAt = prev?.hiddenAt ?? NOT_HIDING;
        if (prev && !prev.visible && visible) {
          const left = Math.max(0, 1 - (now - prev.hiddenAt) / FADE_S);
          shownAt = now - FADE_S * left;
          hiddenAt = NOT_HIDING;
        } else if (prev?.visible && !visible) {
          hiddenAt = now;
        } else if (!prev && !visible) {
          hiddenAt = -FADE_S; // first seen hidden: nothing to fade out
        }
        shown.set(key, { visible, shownAt, hiddenAt });
        const fadingOut = !visible && now < hiddenAt + FADE_S;
        if (fadingOut) fadeOutEnds = Math.max(fadeOutEnds, hiddenAt + FADE_S);
        const fade = s.levelFade(d);
        out.push({
          gene: label,
          level: d,
          positions,
          visible: visible || fadingOut,
          keep: s.keep,
          births: fade?.births ?? null,
          shownAt,
          hiddenAt: visible ? NOT_HIDING : hiddenAt,
          fadeUntil: Math.max(fade?.until ?? 0, shownAt, fadingOut ? hiddenAt : 0) + FADE_S,
        });
      }
    }
    for (const key of shown.keys()) if (!seen.has(key)) shown.delete(key);
    // Re-render once the last fade-out ends, so faded levels stop being drawn.
    if (fadeOutEnds > 0) {
      if (fadeOutTimer.current) clearTimeout(fadeOutTimer.current);
      fadeOutTimer.current = setTimeout(
        () => {
          fadeOutTimer.current = null;
          bump();
        },
        (fadeOutEnds - now) * 1000 + 30,
      );
    }
    return out;
  }, [selection, version, bump]);

  // The menu shows each gene's full count from the store, fixed however much
  // of it is drawn; an entry appears once the gene's level 0 has landed (until
  // then the menu shows it loading). Keyed on which genes are ready, not on
  // `version`, so it doesn't change with every fetch.
  const ready = selection
    .filter(({ label }) => active.current.get(label)?.level0)
    .map(({ label }) => label)
    .join('\n');
  const transcriptsData = useMemo<TranscriptsData>(() => {
    const out: TranscriptsData = {};
    if (!store) return out;
    const readyGenes = new Set(ready.split('\n'));
    for (const { label, value } of selection) {
      const id = geneId.get(label);
      if (id === undefined || !readyGenes.has(label)) continue;
      const [start, end] = store.geneRows(id);
      out[label] = {
        transcriptPositions: EMPTY_POSITIONS,
        transcriptQScores: EMPTY_Q,
        transcriptIndex: value,
        nTotalTranscripts: end - start,
        nDownsampledTranscripts: end - start,
        isDownsampled: false,
      };
    }
    return out;
  }, [store, geneId, selection, ready]);

  const names = useMemo(
    () =>
      (store?.genes ?? []).filter(
        (g) => !CONTROL_PREFIXES.some((p) => g.toLowerCase().startsWith(p)),
      ),
    [store],
  );
  // Each gene's transcripts in the tissue, aligned with `names`: read from the
  // store's in-memory row offsets, so it costs nothing to fetch.
  const geneTotals = useMemo(() => {
    if (!store) return null;
    return names.map((g) => {
      const [start, end] = store.geneRows(geneId.get(g)!);
      return end - start;
    });
  }, [store, names, geneId]);

  return {
    names,
    geneTotals,
    isAvailable: !!store,
    loading: !!url && !store && !error,
    error,
    levels,
    transcriptsData,
    loadPairedDensity,
    loadRegion,
    flush,
  };
};
