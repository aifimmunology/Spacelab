import type { TissueSet } from '../config/types';

// Root keys of tissue-set-manifest.json that are deployment options, not tissue uuids.
// Everything else at the root is a tissue.
const ROOT_OPTIONS = ['allowCloudConnect'] as const;

export interface ParsedManifest {
  tissues: TissueSet;
  // False hides the "connect a data source" button and its help text. Only an explicit
  // `false` turns it off.
  allowCloudConnect: boolean;
}

export function parseTissueManifest(raw: Record<string, unknown>): ParsedManifest {
  const tissues: Record<string, unknown> = { ...raw };
  for (const key of ROOT_OPTIONS) delete tissues[key];
  return { tissues: tissues as TissueSet, allowCloudConnect: raw.allowCloudConnect !== false };
}
