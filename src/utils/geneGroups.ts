// A tissue's gene groups, from the manifest's `geneGroups`:
//
//   "geneGroups": {
//     "T cell markers": ["CD3E", "CD4", "CD8A"],
//     "Myeloid": ["CD14", "CD68"]
//   }
//
// Group order is the manifest's key order. Genes are matched to the panel
// case-insensitively, like pasted gene lists.

export interface GeneGroup {
  name: string;
  genes: string[];
}

// Malformed input is dropped piece by piece, like the manifest's other optional
// fields: non-string genes, duplicate genes and empty groups are skipped.
export const parseGeneGroups = (raw: unknown): GeneGroup[] => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const groups: GeneGroup[] = [];
  for (const [name, list] of Object.entries(raw)) {
    if (!name.trim() || !Array.isArray(list)) continue;
    const seen = new Set<string>();
    const genes: string[] = [];
    for (const g of list) {
      const gene = typeof g === 'string' ? g.trim() : '';
      if (!gene || seen.has(gene.toLowerCase())) continue;
      seen.add(gene.toLowerCase());
      genes.push(gene);
    }
    if (genes.length > 0) groups.push({ name, genes });
  }
  return groups;
};

export interface ResolvedGeneGroup {
  name: string;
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
  return groups.map(({ name, genes }) => {
    const found: ResolvedGeneGroup['genes'] = [];
    for (const g of genes) {
      const idx = byLower.get(g.toLowerCase());
      if (idx !== undefined) found.push({ label: transcriptNames[idx], value: idx });
    }
    return { name, genes: found, missing: genes.length - found.length };
  });
};
