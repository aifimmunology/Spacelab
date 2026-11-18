import { describe, expect, it } from 'vitest';

import { parseTissueManifest } from './tissueManifest';

describe('parseTissueManifest', () => {
  const tissue = { majorLabel: 'A' };

  it('allows cloud connect unless the manifest says false', () => {
    expect(parseTissueManifest({ a: tissue }).allowCloudConnect).toBe(true);
    expect(parseTissueManifest({ a: tissue, allowCloudConnect: true }).allowCloudConnect).toBe(
      true,
    );
    expect(parseTissueManifest({ a: tissue, allowCloudConnect: false }).allowCloudConnect).toBe(
      false,
    );
  });

  it('only an explicit false disables it', () => {
    expect(parseTissueManifest({ allowCloudConnect: 'no' }).allowCloudConnect).toBe(true);
    expect(parseTissueManifest({ allowCloudConnect: 0 }).allowCloudConnect).toBe(true);
  });

  it('keeps the option out of the tissue list', () => {
    expect(parseTissueManifest({ a: tissue, allowCloudConnect: false }).tissues).toEqual({
      a: tissue,
    });
  });
});
