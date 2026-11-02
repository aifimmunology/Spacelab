import type { CelltypeHierarchy } from '../config/types';

export interface LegendItem {
  celltype: string;
  idx: number;
}

export interface LegendGroup {
  parentKey: string;
  items: LegendItem[];
}

// The cells legend's row order: one flat list by size, or, when a finer hierarchy level is
// plotted, a group per top-level parent (hierarchy order) with its children by size.
// Shared by the sidebar and the heatmap so the two never disagree.
export function legendGroups(
  cats: string[],
  codes: Record<number, { length: number } | undefined>,
  hierarchy: CelltypeHierarchy,
  selectionValue: string | undefined,
): { grouped: boolean; groups: LegendGroup[] } {
  const hierarchyLevels: string[] = hierarchy.celltype_hierarchy_levels || [];
  const hierarchyKeys = (hierarchy.keys || {}) as Record<string, Record<string, string[]>>;
  const l1Keys = Object.keys(hierarchyKeys);

  const isHierarchyLevelSelected = selectionValue
    ? hierarchyLevels.includes(selectionValue)
    : false;
  const isPlottingLevel1 = cats.every((cat) => l1Keys.includes(cat));
  const grouped = isHierarchyLevelSelected && !isPlottingLevel1;

  const count = (i: number) => codes[i]?.length || 0;
  const bySize = (a: LegendItem, b: LegendItem) => count(b.idx) - count(a.idx);
  const items = cats.map((celltype, idx) => ({ celltype, idx }));

  if (!grouped) return { grouped, groups: [{ parentKey: '', items: items.sort(bySize) }] };

  // Level names vary per dataset (e.g. label_L2/label_L3 or label_coarse/label_medium/
  // label_fine), so match against any child-level array under each top-level parent.
  const getParentL1 = (catName: string) => {
    for (const [l1, levels] of Object.entries(hierarchyKeys)) {
      for (const values of Object.values(levels)) {
        if (Array.isArray(values) && values.includes(catName)) return l1;
      }
    }
    return catName;
  };

  const byParent: Record<string, LegendItem[]> = {};
  for (const item of items) {
    const parent = getParentL1(item.celltype);
    if (!byParent[parent]) byParent[parent] = [];
    byParent[parent].push(item);
  }

  const groups = Object.keys(byParent)
    .sort((a, b) => {
      const aIdx = l1Keys.indexOf(a);
      const bIdx = l1Keys.indexOf(b);
      if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx;
      if (aIdx !== -1) return -1;
      if (bIdx !== -1) return 1;
      return a.localeCompare(b);
    })
    .map((parentKey) => ({ parentKey, items: byParent[parentKey].sort(bySize) }));
  return { grouped, groups };
}
