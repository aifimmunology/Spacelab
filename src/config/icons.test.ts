import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import icons from './icons.json';

// Any icon missing from the bundle silently falls back to api.iconify.design,
// which breaks offline installs. Fix a failure with `bun run icons`.
const usedIcons = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return usedIcons(p);
    if (!/\.tsx?$/.test(f) || /\.test\.tsx?$/.test(f)) return [];
    return [...readFileSync(p, 'utf8').matchAll(/['"]([a-z0-9-]+:[a-z0-9-]+)['"]/g)]
      .map((m) => m[1])
      .filter((name) => /^(material-symbols-light|mdi|ph):/.test(name));
  });

describe('bundled icons', () => {
  it('includes every icon referenced in src', () => {
    const bundled = new Set(Object.keys(icons.icons));
    const missing = [...new Set(usedIcons('src'))].filter(
      (name) => !name.startsWith(`${icons.prefix}:`) || !bundled.has(name.split(':')[1]),
    );
    expect(missing).toEqual([]);
  });
});
