// Regenerates src/config/icons.json: the subset of Material Symbols Light icons the
// app uses, bundled so nothing is fetched from api.iconify.design at runtime
// (offline / firewalled installs, e.g. `pip install spacelab`).
// Run after adding an icon: bun run icons
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getIcons } from '@iconify/utils';
import collection from '@iconify-json/material-symbols-light/icons.json';

const PREFIX = 'material-symbols-light';
const names = new Set<string>();
const walk = (dir: string) => {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f)) {
      for (const m of readFileSync(p, 'utf8').matchAll(/material-symbols-light:([a-z0-9-]+)/g)) {
        names.add(m[1]);
      }
    }
  }
};
walk('src');

const subset = getIcons(collection, [...names].sort());
if (!subset) throw new Error('no icons found');
const missing = [...names].filter((n) => !subset.icons[n] && !subset.aliases?.[n]);
if (missing.length) throw new Error(`unknown ${PREFIX} icons: ${missing.join(', ')}`);
writeFileSync('src/config/icons.json', `${JSON.stringify(subset)}\n`);
console.log(`wrote ${names.size} icons to src/config/icons.json`);
