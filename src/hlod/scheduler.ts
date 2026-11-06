// Per-gene fetch and cache manager. Panning and zooming are the same
// operation: compute the wanted cells per level for the view (plus a halo),
// diff against what is loaded or in flight, fetch the difference as coalesced
// row ranges, coarse levels first. Nothing is fetched or concatenated per
// frame: update() is debounced, and a level's buffer is rebuilt only when a
// fetch lands or the set of wanted cells changes.
//
// A level's buffer holds the loaded cells inside the halo, not every cached
// cell, so GPU memory tracks the view (~(1 + 2·halo)^2 · Pmax rows) while the
// cache (up to budgetBytes) keeps cells around for panning or zooming back.

import { cellBox, cellsInBox, coalesce, expand, intersects, rangesFor } from './cells';
import { chooseDepth } from './depth';
import type { GenePlan } from './share';
import type { Box, Extent, GeneIndex, RowRange } from './types';

export interface CoordsSource {
  readCoords(start: number, end: number, signal?: AbortSignal): Promise<Float32Array>;
}

export interface SchedulerOptions {
  Pmax: number; // in-view rows across the drawn levels
  halo: number; // fraction of the view fetched on each side, not counted toward Pmax
  debounceMs: number;
  maxInflight: number;
  maxGapRows: number;
  budgetBytes: number; // cached cell bytes (levels >= 1) before eviction
  keepMargin: number; // cells within this many view sizes of the view are never evicted
  cancelViews: number; // in-flight ranges this many view widths away are aborted
  // Depth and row target from a budget shared across genes (share.ts); without
  // it the gene picks its own depth within Pmax and draws every row.
  plan?: (view: Box) => GenePlan | undefined;
}

export const DEFAULT_SCHEDULER_OPTIONS: SchedulerOptions = {
  Pmax: 100_000,
  halo: 0.25,
  debounceMs: 100,
  maxInflight: 6,
  maxGapRows: 32_768,
  budgetBytes: 256 * 1024 * 1024,
  keepMargin: 2.0,
  cancelViews: 2,
};

export interface LevelChange {
  levels: number[]; // levels whose buffer was replaced
  depthChanged: boolean;
}

interface CachedCell {
  data: Float32Array;
  lastUsed: number;
  // When the cell last entered its level's buffer (clock() seconds), for fading
  // its points in; kept while it stays in the buffer.
  enteredAt: number;
}

interface Composed {
  key: string;
  cells: Set<number>;
  data: Float32Array;
  births: Float32Array; // per point: its cell's enteredAt
  until: number; // the latest enteredAt in the buffer
}

interface Inflight {
  d: number;
  range: RowRange;
  ctrl: AbortController;
}

const EMPTY = new Float32Array(0);

const defaultClock = () => performance.now() / 1000;

const center = (b: Box): [number, number] => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];

export class GeneScheduler {
  level0: Float32Array | null = null;
  readonly loaded = new Map<number, Map<number, CachedCell>>();
  bytes = 0;
  currentDepth = 0;
  private opts: SchedulerOptions;
  private view: Box | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inflight = new Map<string, Inflight>();
  private inflightCells = new Map<number, Set<number>>();
  private queue: { d: number; range: RowRange }[] = [];
  private wanted = new Map<number, number[]>();
  private composed = new Map<number, Composed>();
  private plan: GenePlan | null = null;
  // Per level: the share of its wanted rows that are loaded.
  private loadedShare = new Map<number, number>();
  private clock = 0;
  private disposed = false;
  private started: Promise<void> | null = null;

  constructor(
    private store: CoordsSource,
    readonly index: GeneIndex,
    private extent: Extent,
    opts: Partial<SchedulerOptions>,
    private onChange: (change: LevelChange) => void,
    // Timestamps for the per-point fade-in; injectable for tests.
    private clockSeconds: () => number = defaultClock,
  ) {
    this.opts = { ...DEFAULT_SCHEDULER_OPTIONS, ...opts };
  }

  get Pmax(): number {
    return this.opts.Pmax;
  }

  // Loads the whole of level 0 (one request), then runs update for the view.
  start(): Promise<void> {
    if (!this.started) {
      const { index } = this;
      this.started = this.store.readCoords(index.levelStart(0), index.levelEnd(0)).then((data) => {
        if (this.disposed) return;
        this.level0 = data;
        this.onChange({ levels: [0], depthChanged: false });
        this.flush();
      });
    }
    return this.started;
  }

  setPmax(Pmax: number) {
    if (Pmax === this.opts.Pmax) return;
    this.opts.Pmax = Pmax;
    if (this.view) this.update(this.view);
  }

  // Cells within keepMargin of the view stay cached even over budget.
  setBudget(bytes: number) {
    if (bytes === this.opts.budgetBytes) return;
    this.opts.budgetBytes = bytes;
    if (!this.view) return;
    const levels = this.evict(this.view);
    if (levels.length) this.onChange({ levels, depthChanged: false });
  }

  update(view: Box) {
    this.view = view;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), this.opts.debounceMs);
  }

  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.view && this.level0 && !this.disposed) this.run(this.view);
  }

  levelData(d: number): Float32Array {
    if (d === 0) return this.level0 ?? EMPTY;
    return this.composed.get(d)?.data ?? EMPTY;
  }

  // When each point of levelData(d) entered the buffer, and the latest of those;
  // null for level 0, which loads once with the gene and is swept in instead.
  levelFade(d: number): { births: Float32Array; until: number } | null {
    const c = d === 0 ? undefined : this.composed.get(d);
    return c ? { births: c.births, until: c.until } : null;
  }

  // Share of the drawn levels' points to keep (thinPoints) so the gene draws its
  // planned rows. Counts only what has loaded, so a deeper level still in
  // flight doesn't thin the levels already on screen.
  get keep(): number {
    const p = this.plan;
    if (!p) return 1;
    let drawn = this.level0 ? p.counts[0] : 0;
    for (let d = 1; d < p.counts.length; d++) drawn += p.counts[d] * (this.loadedShare.get(d) ?? 0);
    return drawn > 0 ? Math.min(1, p.target / drawn) : 1;
  }

  // Rows in the buffers of the visible levels.
  visibleRows(): number {
    let n = 0;
    for (let d = 0; d <= this.currentDepth; d++) n += this.levelData(d).length / 2;
    return n;
  }

  get inflightCount(): number {
    return this.inflight.size;
  }

  // Stops fetching but keeps every cached cell, for a gene parked off screen;
  // the next update() resumes it.
  suspend() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const f of this.inflight.values()) f.ctrl.abort();
    this.inflight.clear();
    this.inflightCells.clear();
    this.queue = [];
  }

  dispose() {
    this.disposed = true;
    this.suspend();
  }

  private run(view: Box) {
    const { index, extent, opts } = this;
    const keep = this.keep;
    this.plan = opts.plan?.(view) ?? null;
    const D = this.plan ? this.plan.D : chooseDepth(view, index, extent, opts.Pmax).D;
    const depthChanged = D !== this.currentDepth;
    this.currentDepth = D;
    const halo = expand(view, opts.halo);
    const [cx, cy] = center(view);
    const now = ++this.clock;
    const changed: number[] = [];
    this.queue = [];
    for (let d = 1; d <= D; d++) {
      const depth = d + index.g;
      const wanted = cellsInBox(halo, depth, extent).filter((c) => index.cellCount(d, c) > 0);
      this.wanted.set(d, wanted);
      const cached = this.loaded.get(d);
      const pending = this.inflightCells.get(d);
      const missing: number[] = [];
      for (const c of wanted) {
        const hit = cached?.get(c);
        if (hit) hit.lastUsed = now;
        else if (!pending?.has(c)) missing.push(c);
      }
      const dist = (c: number) => {
        const [x, y] = center(cellBox(c, depth, extent));
        return Math.hypot(x - cx, y - cy);
      };
      const ranges = coalesce(rangesFor(index, d, missing), opts.maxGapRows)
        .map((range) => ({ range, dist: Math.min(...range.cells.map(dist)) }))
        .sort((a, b) => a.dist - b.dist);
      for (const { range } of ranges) this.queue.push({ d, range });
      if (this.recompose(d)) changed.push(d);
    }
    this.cancelFar(view);
    this.pump();
    for (const d of this.evict(view)) if (!changed.includes(d)) changed.push(d);
    if (changed.length || depthChanged || this.keep !== keep)
      this.onChange({ levels: changed, depthChanged });
  }

  // Rebuilds level d's buffer from the cached cells it wants; false if unchanged.
  private recompose(d: number): boolean {
    const cached = this.loaded.get(d);
    const wanted = this.wanted.get(d) ?? [];
    const cells = wanted.filter((c) => cached?.has(c));
    let wantedRows = 0;
    let loadedRows = 0;
    for (const c of wanted) {
      const rows = this.index.cellCount(d, c);
      wantedRows += rows;
      if (cached?.has(c)) loadedRows += rows;
    }
    this.loadedShare.set(d, wantedRows ? loadedRows / wantedRows : 1);
    const key = cells.join(',');
    const prev = this.composed.get(d);
    if (prev?.key === key) return false;
    const now = this.clockSeconds();
    let n = 0;
    for (const c of cells) n += (cached as Map<number, CachedCell>).get(c)!.data.length;
    const data = new Float32Array(n);
    const births = new Float32Array(n / 2);
    let until = 0;
    let o = 0;
    for (const c of cells) {
      const cell = (cached as Map<number, CachedCell>).get(c)!;
      // New to the buffer (just landed, or panned back over): fade it in.
      if (!prev?.cells.has(c)) cell.enteredAt = now;
      data.set(cell.data, o);
      births.fill(cell.enteredAt, o / 2, (o + cell.data.length) / 2);
      until = Math.max(until, cell.enteredAt);
      o += cell.data.length;
    }
    this.composed.set(d, { key, cells: new Set(cells), data, births, until });
    return true;
  }

  private pump() {
    while (this.inflight.size < this.opts.maxInflight && this.queue.length) {
      const { d, range } = this.queue.shift()!;
      this.issue(d, range);
    }
  }

  private issue(d: number, range: RowRange) {
    const key = `${d}:${range.start}-${range.end}`;
    const ctrl = new AbortController();
    this.inflight.set(key, { d, range, ctrl });
    const pending = this.inflightCells.get(d) ?? new Set<number>();
    this.inflightCells.set(d, pending);
    for (const c of range.cells) pending.add(c);
    const settle = () => {
      this.inflight.delete(key);
      for (const c of range.cells) pending.delete(c);
    };
    this.store
      .readCoords(range.start, range.end, ctrl.signal)
      .then((buf) => {
        if (ctrl.signal.aborted || this.disposed) return;
        settle();
        this.arrive(d, range, buf);
      })
      .catch((err) => {
        if (ctrl.signal.aborted || this.disposed) return;
        settle();
        console.warn(`hlod: rows ${range.start}-${range.end} failed`, err);
      })
      .finally(() => {
        if (!this.disposed) this.pump();
      });
  }

  private arrive(d: number, range: RowRange, buf: Float32Array) {
    const cached = this.loaded.get(d) ?? new Map<number, CachedCell>();
    this.loaded.set(d, cached);
    for (const c of range.cells) {
      const [s, e] = this.index.cellRange(d, c);
      // slice, not subarray: each cell owns its memory, so evicting one frees
      // it and the coalesced response (gap rows included) can be collected.
      const data = buf.slice(2 * (s - range.start), 2 * (e - range.start));
      const prev = cached.get(c);
      if (prev) this.bytes -= prev.data.byteLength;
      cached.set(c, { data, lastUsed: this.clock, enteredAt: prev?.enteredAt ?? 0 });
      this.bytes += data.byteLength;
    }
    const changed = new Set<number>();
    if (this.recompose(d)) changed.add(d);
    if (this.view) for (const e of this.evict(this.view)) changed.add(e);
    if (changed.size) this.onChange({ levels: [...changed], depthChanged: false });
  }

  // Aborts in-flight ranges none of whose cells are wanted any more and that
  // lie far from the view; nearer ones land and become cache.
  private cancelFar(view: Box) {
    const far = this.opts.cancelViews * Math.max(view[2] - view[0], view[3] - view[1]);
    const [cx, cy] = center(view);
    for (const [key, f] of this.inflight) {
      const wanted = new Set(this.wanted.get(f.d) ?? []);
      if (f.d <= this.currentDepth && f.range.cells.some((c) => wanted.has(c))) continue;
      const depth = f.d + this.index.g;
      const near = f.range.cells.some((c) => {
        const [x, y] = center(cellBox(c, depth, this.extent));
        return Math.hypot(x - cx, y - cy) <= far;
      });
      if (near) continue;
      f.ctrl.abort();
      this.inflight.delete(key);
      const pending = this.inflightCells.get(f.d);
      for (const c of f.range.cells) pending?.delete(c);
    }
  }

  // Drops the least recently used cells outside keepMargin views of the view
  // until the cache fits its budget. Returns the levels whose buffer changed.
  private evict(view: Box): number[] {
    if (this.bytes <= this.opts.budgetBytes) return [];
    const keep = expand(view, this.opts.keepMargin);
    const candidates: { d: number; c: number; lastUsed: number }[] = [];
    for (const [d, cached] of this.loaded) {
      const depth = d + this.index.g;
      for (const [c, cell] of cached) {
        if (!intersects(cellBox(c, depth, this.extent), keep)) {
          candidates.push({ d, c, lastUsed: cell.lastUsed });
        }
      }
    }
    candidates.sort((a, b) => a.lastUsed - b.lastUsed);
    const touched = new Set<number>();
    for (const { d, c } of candidates) {
      if (this.bytes <= this.opts.budgetBytes) break;
      const cached = this.loaded.get(d)!;
      this.bytes -= cached.get(c)!.data.byteLength;
      cached.delete(c);
      touched.add(d);
    }
    return [...touched].filter((d) => this.recompose(d));
  }
}
