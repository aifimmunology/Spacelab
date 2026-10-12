import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import icons from './icons.json';

// Any icon missing from the bundle silently falls back to api.iconify.design,
// which breaks offline installs. Fix a failure with `bun run icons`, or switch
// an icon from another set to its material-symbols-light equivalent.
//
// Icons are recognised by their Iconify set prefix rather than by the `icon`
// prop, because several are picked inside ternaries (icon={open ? 'a' : 'b'}).
// The set list is broad on purpose: a sibling set (e.g. material-symbols:,
// not -light) is the easy mistake, and any quoted "a:b" would also match
// non-icons such as storage keys.
const ICON_SET =
  /^(material-symbols(-light)?|mdi|ph|ic|fa\d?(-[a-z]+)?|tabler|lucide|carbon|heroicons(-[a-z]+)?|bi|ri|ion|iconoir|fluent|uil|ant-design|octicon|eva|feather):/;

const usedIcons = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return usedIcons(p);
    if (!/\.tsx?$/.test(f) || /\.test\.tsx?$/.test(f)) return [];
    return [...readFileSync(p, 'utf8').matchAll(/['"]([a-z0-9-]+:[a-z0-9-]+)['"]/g)]
      .map((m) => m[1])
      .filter((name) => ICON_SET.test(name));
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
