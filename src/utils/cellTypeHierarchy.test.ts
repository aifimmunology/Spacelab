import { describe, expect, it } from 'vitest';
import { parseCellTypeHierarchy } from './cellTypeHierarchy';

const valid = {
  levels: ['label_L1', 'label_L2', 'label_L3'],
  children: {
    Stromal: { label_L2: ['FRC', 'FDC'], label_L3: ['FRC', 'ACTA2 FRC', 'FDC'] },
    Myeloid: { label_L2: ['Myeloid'], label_L3: ['Macrophage', 'DC'] },
  },
};

describe('parseCellTypeHierarchy', () => {
  it('returns the shape the legend grouping reads, keeping the parents in order', () => {
    const h = parseCellTypeHierarchy(valid);
    expect(h).toEqual({
      celltype_hierarchy_levels: ['label_L1', 'label_L2', 'label_L3'],
      keys: valid.children,
    });
    expect(Object.keys(h!.keys)).toEqual(['Stromal', 'Myeloid']);
  });

  it.each([undefined, null, 'x', [], {}, { levels: ['a', 'b'] }, { children: valid.children }])(
    'is null without usable levels and children (%j)',
    (raw) => {
      expect(parseCellTypeHierarchy(raw)).toBeNull();
    },
  );

  it('needs at least two distinct levels', () => {
    expect(parseCellTypeHierarchy({ ...valid, levels: ['label_L1'] })).toBeNull();
    expect(parseCellTypeHierarchy({ ...valid, levels: ['label_L1', 'label_L1'] })).toBeNull();
  });

  it('drops malformed pieces and keeps the rest', () => {
    const h = parseCellTypeHierarchy({
      levels: ['label_L1', 7, 'label_L2', ''],
      children: {
        Stromal: { label_L2: ['FRC', 3, null], label_L1: ['ignored'], other_col: ['ignored'] },
        Broken: 'not an object',
        Lymphoid: { label_L2: 'not a list' },
      },
    });
    expect(h).toEqual({
      celltype_hierarchy_levels: ['label_L1', 'label_L2'],
      keys: { Stromal: { label_L2: ['FRC'] }, Lymphoid: {} },
    });
  });

  it('keeps a cell type listed under several parents as written', () => {
    const h = parseCellTypeHierarchy({
      levels: ['a', 'b'],
      children: { X: { b: ['shared', 'x only'] }, Y: { b: ['shared'] } },
    });
    expect(h?.keys).toEqual({ X: { b: ['shared', 'x only'] }, Y: { b: ['shared'] } });
  });

  it('is null when no parent survives', () => {
    expect(parseCellTypeHierarchy({ levels: ['a', 'b'], children: { X: 5 } })).toBeNull();
  });
});
