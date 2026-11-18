// Gzipped size of the built app's JavaScript (dist/assets/*.js), checked against
// bundle-budget.json and, when given, compared with the base branch's build.
// Writes a markdown table for the CI job summary and fails when over budget.
//
// Usage: bun scripts/bundle-size.ts <dist> [--base <base.json>] [--out <out.json>] [--measure-only]
// --measure-only writes --out and stops: for measuring the base branch's build.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

type Sizes = { totalKB: number; largest: { file: string; kb: number } };

const args = process.argv.slice(2);
const dist = args[0];
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
if (!dist) {
  console.error('usage: bun scripts/bundle-size.ts <dist> [--base <base.json>] [--out <out.json>]');
  process.exit(1);
}

const measure = (dir: string): Sizes => {
  const assets = join(dir, 'assets');
  let total = 0;
  let largest = { file: '', kb: 0 };
  for (const f of readdirSync(assets)) {
    if (!f.endsWith('.js')) continue;
    const kb = gzipSync(readFileSync(join(assets, f))).length / 1024;
    total += kb;
    if (kb > largest.kb) largest = { file: f, kb };
  }
  return { totalKB: total, largest };
};

const sizes = measure(dist);
const outPath = opt('--out');
if (outPath) writeFileSync(outPath, JSON.stringify(sizes));
if (args.includes('--measure-only')) process.exit(0);
const basePath = opt('--base');
const base: Sizes | null =
  basePath && existsSync(basePath) ? JSON.parse(readFileSync(basePath, 'utf8')) : null;

// Next to this script, so it is found whichever checkout the build is measured in.
const budget = JSON.parse(readFileSync(join(import.meta.dir, '..', 'bundle-budget.json'), 'utf8')) as {
  totalGzipKB: number;
  largestChunkGzipKB: number;
};

const kb = (v: number) => `${v.toFixed(0)} KB`;
const delta = (now: number, was: number | undefined) => {
  if (was === undefined) return '';
  const d = now - was;
  return ` (${d >= 0 ? '+' : ''}${d.toFixed(1)} KB)`;
};

const rows = [
  ['All JS', sizes.totalKB, base?.totalKB, budget.totalGzipKB],
  [`Largest chunk (${sizes.largest.file})`, sizes.largest.kb, base?.largest.kb, budget.largestChunkGzipKB],
] as const;

const lines = ['## Bundle size (gzipped)', '', '| | Size | Budget |', '| --- | ---: | ---: |'];
const over: string[] = [];
for (const [label, now, was, limit] of rows) {
  lines.push(`| ${label} | ${kb(now)}${delta(now, was)} | ${kb(limit)} |`);
  if (now > limit) over.push(`${label}: ${kb(now)} is over the ${kb(limit)} budget`);
}
console.log(lines.join('\n'));
for (const o of over) console.error(`::error title=Bundle over budget::${o}`);
if (over.length) {
  console.error(
    'Raise the budget in bundle-budget.json only if the growth is intended (and say why in the PR).',
  );
  process.exit(1);
}
