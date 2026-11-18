// A tissue's gene groups, from the manifest's `geneGroups`:
//
//   "geneGroups": {
//     "T cell markers": ["CD3E", "CD4", "CD8A"],
//     "Myeloid": { "genes": ["CD14", "CD68"], "active": true }
//   }
//
// A group is a gene list, or an object with the list under `genes` and an optional
// boolean `active`: the tissue then opens with the group's genes already on.
//
// Group order is the manifest's key order. Genes are matched to the panel
// case-insensitively, like pasted gene lists.

export interface GeneGroup {
  name: string;
  genes: string[];
  active: boolean;
  // Set on the user's own groups (see CustomGeneGroup); manifest groups have none.
  id?: string;
}

// Trims, drops non-strings and empties, and removes repeats ignoring case: the
// cleanup a manifest group and a custom group both get. `max` stops reading early.
const cleanGenes = (list: unknown[], max = Infinity): string[] => {
  const seen = new Set<string>();
  const genes: string[] = [];
  for (const g of list) {
    if (genes.length >= max) break;
    const gene = typeof g === 'string' ? g.trim() : '';
    if (!gene || seen.has(gene.toLowerCase())) continue;
    seen.add(gene.toLowerCase());
    genes.push(gene);
  }
  return genes;
};

// Malformed input is dropped piece by piece, like the manifest's other optional
// fields: non-string genes, duplicate genes and empty groups are skipped.
export const parseGeneGroups = (raw: unknown): GeneGroup[] => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const groups: GeneGroup[] = [];
  for (const [name, value] of Object.entries(raw)) {
    const isObject = !!value && typeof value === 'object' && !Array.isArray(value);
    const list = isObject ? (value as { genes?: unknown }).genes : value;
    if (!name.trim() || !Array.isArray(list)) continue;
    const genes = cleanGenes(list);
    if (genes.length > 0) {
      const active = isObject && (value as { active?: unknown }).active === true;
      groups.push({ name, genes, active });
    }
  }
  return groups;
};

// --- Custom groups: gene lists the user makes in the Transcripts menu ---
//
// Kept per tissue and carried by shared links, saved views and presets (the
// transcripts slice's `groups`). Genes are stored by name, not panel index, so a
// group still works in another tissue; the genes that panel lacks show as "not in
// this panel". The caps keep a link within what URLs reliably carry.
export const MAX_GROUP_NAME = 60;
export const MAX_CUSTOM_GROUPS = 25;
export const MAX_GENES_PER_GROUP = 500;

export interface CustomGeneGroup {
  id: string;
  name: string;
  genes: string[];
}

// Share form: [name, genes][] pairs, not an object, which would reorder integer-like
// names ("1") to the front. The id is left out and made again on restore.
export type SharedGroups = [string, string[]][];

let nextGroupId = 0;
export const newGroupId = () => `g${Date.now().toString(36)}${(nextGroupId++).toString(36)}`;

// A user-typed group name: trimmed and cut to the cap.
export const cleanGroupName = (name: string) => name.trim().slice(0, MAX_GROUP_NAME);

// Lenient like the manifest's groups: a bad entry is dropped on its own, never the
// whole list. Repeats of a name are kept (the id tells groups apart).
export const parseSharedGroups = (raw: unknown): SharedGroups | undefined => {
  if (!Array.isArray(raw)) return undefined;
  const out: SharedGroups = [];
  for (const entry of raw) {
    if (out.length >= MAX_CUSTOM_GROUPS) break;
    if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !Array.isArray(entry[1])) continue;
    const name = cleanGroupName(entry[0]);
    const genes = cleanGenes(entry[1], MAX_GENES_PER_GROUP);
    if (name && genes.length > 0) out.push([name, genes]);
  }
  return out.length > 0 ? out : undefined;
};

export const customGroupsToShare = (groups: CustomGeneGroup[]): SharedGroups =>
  groups.map((g) => [g.name, g.genes]);

export const customGroupsFromShare = (shared: SharedGroups): CustomGeneGroup[] =>
  shared.map(([name, genes]) => ({ id: newGroupId(), name, genes }));

// The groups after saving one: appended when `id` is null (under `newId`), else the group
// with that id updated. Null when nothing would be saved: no name or no genes, the group
// cap is reached, or the group being edited is gone. The one rule set behind the save, so
// the answer it gives and the list it makes can't disagree.
export const saveCustomGroup = (
  groups: CustomGeneGroup[],
  id: string | null,
  name: string,
  genes: string[],
  newId: string,
): CustomGeneGroup[] | null => {
  const clean = cleanGroupName(name);
  if (!clean || genes.length === 0) return null;
  if (id === null) {
    return groups.length >= MAX_CUSTOM_GROUPS
      ? null
      : [...groups, { id: newId, name: clean, genes }];
  }
  if (!groups.some((g) => g.id === id)) return null;
  return groups.map((g) => (g.id === id ? { ...g, name: clean, genes } : g));
};

// What the menus list: a custom group is a plain group, never "active" on open.
export const customToGeneGroups = (groups: CustomGeneGroup[]): GeneGroup[] =>
  groups.map((g) => ({ id: g.id, name: g.name, genes: g.genes, active: false }));

// Genes pasted or typed as a list: commas, semicolons or whitespace between them,
// with the quotes and brackets of a Python-style list stripped. Repeats are dropped.
export const parseGeneTokens = (text: string): string[] =>
  cleanGenes(text.split(/[\s,;]+/).map((t) => t.replace(/^["'[\]()]+|["'[\]()]+$/g, '')));

// The group's key in a menu: a custom group's name may repeat or match a manifest
// group's, so it is keyed by id.
export const groupKey = (group: { id?: string; name: string }) =>
  group.id ? `custom:${group.id}` : group.name;

export interface ResolvedGeneGroup {
  id?: string;
  name: string;
  active: boolean;
  // Group genes present in the panel, as dropdown selections.
  genes: { label: string; value: number }[];
  // How many of the group's genes the panel does not have.
  missing: number;
}

export const resolveGeneGroups = (
  groups: GeneGroup[],
  transcriptNames: string[],
): ResolvedGeneGroup[] => {
  const byLower = new Map<string, number>();
  transcriptNames.forEach((n, i) => {
    byLower.set(n.toLowerCase(), i);
  });
  return groups.map(({ id, name, genes, active }) => {
    const found: ResolvedGeneGroup['genes'] = [];
    for (const g of genes) {
      const idx = byLower.get(g.toLowerCase());
      if (idx !== undefined) found.push({ label: transcriptNames[idx], value: idx });
    }
    return { id, name, active, genes: found, missing: genes.length - found.length };
  });
};
