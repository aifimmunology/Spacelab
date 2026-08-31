import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The app version lives in three places that must stay in sync:
//   1. package.json "version"            (bumped by the release process)
//   2. src/config/constants.ts APP_VERSION (shown in the UI)
//   3. the newest "### X.Y.Z" heading in CHANGELOG.md
// .github/workflows/release.yml extracts the release notes for a tag by
// scanning CHANGELOG.md for that exact heading format, so both the value and
// the "### X.Y.Z" shape are load-bearing.

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf-8');

describe('app version consistency', () => {
  const pkgVersion = JSON.parse(read('package.json')).version as string;

  it('package.json version is a plain semver triple', () => {
    expect(pkgVersion).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('constants.ts APP_VERSION matches package.json', () => {
    const m = read('src/config/constants.ts').match(/export const APP_VERSION = '([^']+)';/);
    expect(m, 'APP_VERSION declaration not found in src/config/constants.ts').not.toBeNull();
    expect(m![1]).toBe(pkgVersion);
  });

  it('the newest CHANGELOG heading matches package.json', () => {
    const m = read('CHANGELOG.md').match(/^### (\d+\.\d+\.\d+)$/m);
    expect(m, 'no "### X.Y.Z" heading found in CHANGELOG.md').not.toBeNull();
    expect(m![1]).toBe(pkgVersion);
  });
});
