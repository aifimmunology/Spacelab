// Compares two `vitest bench --outputJson` reports (the PR and its base branch) and
// prints a markdown table for the CI job summary. A benchmark more than
// SLOWER_WARN slower gets a GitHub warning annotation; it never fails the job,
// since shared CI runners vary by tens of percent between runs.
//
// Usage: bun scripts/bench-compare.ts <head.json> [base.json]

import { existsSync, readFileSync } from 'node:fs';

const SLOWER_WARN = 0.25;

type Report = {
  files: { groups: { fullName: string; benchmarks: { name: string; mean: number; rme: number }[] }[] }[];
};

const means = (report: Report) => {
  const out = new Map<string, { mean: number; rme: number }>();
  for (const file of report.files) {
    for (const group of file.groups) {
      const groupName = group.fullName.split(' > ').slice(1).join(' > ');
      for (const b of group.benchmarks) out.set(`${groupName} › ${b.name}`, b);
    }
  }
  return out;
};

const [headPath, basePath] = process.argv.slice(2);
if (!headPath) {
  console.error('usage: bun scripts/bench-compare.ts <head.json> [base.json]');
  process.exit(1);
}
const head = means(JSON.parse(readFileSync(headPath, 'utf8')));
const base =
  basePath && existsSync(basePath) ? means(JSON.parse(readFileSync(basePath, 'utf8'))) : null;

const ms = (v: number) => `${v.toFixed(v < 10 ? 2 : 1)} ms`;
const lines = ['## Worker benchmarks', ''];
if (!base) lines.push('_No baseline: the base branch could not run these benchmarks._', '');
lines.push(
  base ? '| Benchmark | Base | This PR | Change |' : '| Benchmark | This PR |',
  base ? '| --- | ---: | ---: | ---: |' : '| --- | ---: |',
);

const warnings: string[] = [];
for (const [name, h] of head) {
  const b = base?.get(name);
  if (!base) {
    lines.push(`| ${name} | ${ms(h.mean)} ±${h.rme.toFixed(1)}% |`);
    continue;
  }
  if (!b) {
    lines.push(`| ${name} | — | ${ms(h.mean)} | new |`);
    continue;
  }
  const change = h.mean / b.mean - 1;
  const flag = change > SLOWER_WARN ? ' ⚠️' : '';
  lines.push(
    `| ${name} | ${ms(b.mean)} | ${ms(h.mean)} | ${change >= 0 ? '+' : ''}${(change * 100).toFixed(0)}%${flag} |`,
  );
  if (flag) warnings.push(`${name}: ${ms(b.mean)} → ${ms(h.mean)} (+${(change * 100).toFixed(0)}%)`);
}

console.log(lines.join('\n'));
for (const w of warnings) console.error(`::warning title=Benchmark slower::${w}`);
