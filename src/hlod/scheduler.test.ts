import { describe, expect, it } from 'vitest';
import { cellBox, expand, intersects } from './cells';
import { GeneScheduler, type LevelChange } from './scheduler';
import { FakeStore, fakeGene, settle } from './testing';
import type { Box } from './types';

const setup = (opts = {}, n = 400_000, P = 2_000) => {
  const gene = fakeGene(n, P);
  const store = new FakeStore(gene.coords);
  const changes: LevelChange[] = [];
  const clock = { now: 0 };
  const s = new GeneScheduler(
    store,
    gene.index,
    gene.extent,
    { debounceMs: 0, ...opts },
    (c) => changes.push(c),
    () => clock.now,
  );
  return { gene, store, s, changes, clock };
};

const box = (cx: number, cy: number, half: number): Box => [
  cx - half,
  cy - half,
  cx + half,
  cy + half,
];

const loadAll = async (s: GeneScheduler, view: Box) => {
  s.update(view);
  s.flush();
  for (let i = 0; i < 50 && s.inflightCount > 0; i++) await settle();
  await settle();
};

describe('GeneScheduler', () => {
  it('loads level 0 in one request, then only the in-view cells of deeper levels', async () => {
    const { s, store, gene } = setup({ Pmax: 60_000 });
    s.update(box(700, 300, 60));
    await s.start();
    expect(store.requests[0]).toMatchObject({ start: 0, end: gene.index.levelEnd(0) });
    await loadAll(s, box(700, 300, 60));
    expect(s.currentDepth).toBeGreaterThan(1);
    const fetched = store.requests.slice(1).reduce((a, r) => a + r.end - r.start, 0);
    expect(fetched).toBeLessThan(gene.index.end * 0.15);
    expect(s.visibleRows()).toBeGreaterThan(s.levelData(0).length / 2);
  });

  it('a half-view pan at fixed depth issues <= 2 coalesced requests per level', async () => {
    const { s, store } = setup({ Pmax: 60_000 });
    const view = box(700, 300, 60);
    s.update(view);
    await s.start();
    await loadAll(s, view);
    const D = s.currentDepth;
    store.requests = [];
    await loadAll(s, box(760, 300, 60));
    expect(s.currentDepth).toBe(D);
    const perLevel = new Map<number, number>();
    for (const r of store.requests) {
      const d = [...Array(D + 1).keys()].find(
        (l) => r.start >= s.index.levelStart(l) && r.start < s.index.levelEnd(l),
      )!;
      perLevel.set(d, (perLevel.get(d) ?? 0) + 1);
    }
    for (const n of perLevel.values()) expect(n).toBeLessThanOrEqual(2);
  });

  it('a far jump cancels stale in-flight requests', async () => {
    const { s, store } = setup({ Pmax: 60_000, maxInflight: 100 });
    await s.start();
    store.manual = true;
    s.update(box(700, 300, 40));
    s.flush();
    const stale = [...store.requests.slice(1)];
    expect(stale.length).toBeGreaterThan(0);
    s.update(box(100, 900, 40));
    s.flush();
    expect(stale.every((r) => r.signal?.aborted)).toBe(true);
    const fresh = store.requests.slice(1 + stale.length);
    expect(fresh.length).toBeGreaterThan(0);
    expect(fresh.some((r) => r.signal?.aborted)).toBe(false);
  });

  it('never evicts level 0 or cells within 2 views, and stays within budget', async () => {
    const { s, gene } = setup({ Pmax: 60_000, budgetBytes: 200_000 });
    await s.start();
    const level0 = s.level0;
    for (const [cx, cy] of [
      [100, 100],
      [300, 100],
      [500, 100],
      [700, 100],
      [900, 100],
      [900, 400],
      [600, 700],
    ]) {
      const view = box(cx, cy, 50);
      const before = new Map([...s.loaded].map(([d, m]) => [d, new Set(m.keys())]));
      await loadAll(s, view);
      const keep = expand(view, 2);
      for (const [d, cells] of before) {
        for (const c of cells) {
          if (intersects(cellBox(c, d + gene.index.g, gene.extent), keep)) {
            expect(s.loaded.get(d)!.has(c)).toBe(true);
          }
        }
      }
      expect(s.level0).toBe(level0);
    }
    const keepLast = expand(box(600, 700, 50), 2);
    const outside = [...s.loaded].flatMap(([d, m]) =>
      [...m.keys()].filter((c) => !intersects(cellBox(c, d + gene.index.g, gene.extent), keepLast)),
    );
    // Over budget only by cells that eviction may not touch.
    if (s.bytes > 200_000) expect(outside).toHaveLength(0);
  });

  it('evicts down to a lowered budget right away, without a view change', async () => {
    const { s, gene } = setup({ Pmax: 60_000 });
    await s.start();
    for (const [cx, cy] of [
      [100, 100],
      [500, 100],
      [900, 100],
      [900, 500],
    ]) {
      await loadAll(s, box(cx, cy, 50));
    }
    const full = s.bytes;
    expect(full).toBeGreaterThan(100_000);
    s.setBudget(50_000);
    expect(s.bytes).toBeLessThan(full);
    const keep = expand(box(900, 500, 50), 2);
    const outside = [...s.loaded].flatMap(([d, m]) =>
      [...m.keys()].filter((c) => !intersects(cellBox(c, d + gene.index.g, gene.extent), keep)),
    );
    if (s.bytes > 50_000) expect(outside).toHaveLength(0);
  });

  it('fires levelChanged once per arrival', async () => {
    const { s, store, changes } = setup({ Pmax: 60_000, maxInflight: 100 });
    await s.start();
    store.manual = true;
    s.update(box(700, 300, 60));
    s.flush();
    const pending = store.requests.slice(1);
    expect(pending.length).toBeGreaterThan(1);
    const before = changes.length;
    for (const [i, r] of pending.entries()) {
      r.resolve();
      await settle();
      expect(changes.length).toBe(before + i + 1);
      expect(changes[changes.length - 1].levels).toHaveLength(1);
    }
  });

  it('zooming back out fetches nothing and hides the deeper levels', async () => {
    const { s, store, changes } = setup({ Pmax: 60_000 });
    const wide = box(500, 500, 600);
    await s.start();
    await loadAll(s, wide);
    const shallow = s.currentDepth;
    await loadAll(s, box(700, 300, 40));
    expect(s.currentDepth).toBeGreaterThan(shallow);
    store.requests = [];
    const seen = changes.length;
    await loadAll(s, wide);
    expect(s.currentDepth).toBe(shallow);
    expect(changes.slice(seen).some((c) => c.depthChanged)).toBe(true);
    expect(store.requests).toHaveLength(0);
  });

  it('dispose aborts everything in flight', async () => {
    const { s, store } = setup({ Pmax: 60_000 });
    await s.start();
    store.manual = true;
    s.update(box(700, 300, 60));
    s.flush();
    s.dispose();
    expect(store.requests.slice(1).every((r) => r.signal?.aborted)).toBe(true);
  });

  describe('fade-in times', () => {
    // Every distinct entry time in level d's buffer.
    const times = (s: GeneScheduler, d: number) => new Set(s.levelFade(d)!.births);

    it('stamps points with when they entered the buffer, one time per point', async () => {
      const { s, clock } = setup({ Pmax: 60_000 });
      clock.now = 5;
      const view = box(700, 300, 60);
      s.update(view);
      await s.start();
      await loadAll(s, view);
      const d = s.currentDepth;
      const fade = s.levelFade(d)!;
      expect(fade.births.length).toBe(s.levelData(d).length / 2);
      expect(times(s, d)).toEqual(new Set([5]));
      expect(fade.until).toBe(5);
      expect(s.levelFade(0)).toBeNull();
    });

    it('keeps the time of points already shown when a pan adds cells', async () => {
      const { s, clock } = setup({ Pmax: 60_000 });
      clock.now = 5;
      s.update(box(700, 300, 60));
      await s.start();
      await loadAll(s, box(700, 300, 60));
      const d = s.currentDepth;
      const before = s.levelData(d).length / 2;
      clock.now = 9;
      await loadAll(s, box(760, 300, 60));
      expect(s.currentDepth).toBe(d);
      // Old points stay at 5 (no re-fade); only the newly entered ones are at 9.
      expect(times(s, d)).toEqual(new Set([5, 9]));
      expect(s.levelFade(d)!.until).toBe(9);
      expect(s.levelData(d).length / 2).not.toBe(before);
    });

    it('re-stamps cells that left the buffer and came back from cache', async () => {
      const { s, clock } = setup({ Pmax: 60_000 });
      clock.now = 5;
      const home = box(700, 300, 60);
      s.update(home);
      await s.start();
      await loadAll(s, home);
      const d = s.currentDepth;
      clock.now = 9;
      await loadAll(s, box(1000, 300, 60)); // far enough that home leaves the halo
      clock.now = 14;
      await loadAll(s, home);
      expect(times(s, d)).toEqual(new Set([14]));
    });
  });

  it('with a shared plan, keeps the planned share of every planned level', async () => {
    const view = box(500, 500, 500);
    let plan = { D: 1, target: 1_000, counts: [2_000, 6_000] };
    const { s, changes } = setup({ plan: () => plan });
    expect(s.keep).toBe(1); // no plan yet
    s.update(view);
    await s.start();
    // Level 1 still in flight: level 0 is already thinned to the final share,
    // so level 1's cells only add points when they land.
    expect(s.keep).toBeCloseTo(1_000 / 8_000);
    await loadAll(s, view);
    expect(s.currentDepth).toBe(1);
    expect(s.keep).toBeCloseTo(1_000 / 8_000);
    changes.length = 0;
    plan = { ...plan, target: 4_000 };
    await loadAll(s, box(500, 500, 499.9));
    expect(s.keep).toBeCloseTo(0.5);
    expect(changes.length).toBeGreaterThan(0); // a new share alone re-renders
  });
});
