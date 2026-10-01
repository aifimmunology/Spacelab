// TEMPORARY local memory probe (deleted after use).
import { execSync } from 'node:child_process';
import { chromium, expect, test } from '@playwright/test';
const treeRssMb = (root: number) => {
  const rows = execSync('ps -A -o pid=,ppid=,rss=')
    .toString()
    .trim()
    .split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number));
  const kids = new Map<number, number[]>();
  for (const [pid, ppid] of rows) kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
  const rss = new Map(rows.map(([pid, , r]) => [pid, r]));
  let total = 0;
  const stack = [root];
  while (stack.length) {
    const p = stack.pop()!;
    total += rss.get(p) ?? 0;
    stack.push(...(kids.get(p) ?? []));
  }
  return Math.round(total / 1024);
};
test('mem after rechunk', async () => {
  test.setTimeout(300_000);
  const browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox'],
  });
  const pid = Number(execSync('pgrep -n -f "chrom.*remote-debugging-pipe"').toString());
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(`${process.env.E2E_BASE_URL}/`);
  const card = page
    .locator('.MuiCard-root')
    .filter({ has: page.locator('img[src*="spatialdata_xenium-spatial-viz.zarr"]') });
  await card.getByRole('button', { name: 'Load Tissue' }).click();
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(8000);
  const out = [`open ${treeRssMb(pid)}`];
  const box = (await page.locator('canvas').first().boundingBox())!;
  const cx = box.x + box.width * 0.55,
    cy = box.y + box.height * 0.5;
  for (let z = 1; z <= 5; z++) {
    await page.mouse.move(cx, cy);
    for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -120);
    await page.waitForTimeout(6000);
    out.push(`zoom${z} ${treeRssMb(pid)}`);
  }
  for (let p = 1; p <= 4; p++) {
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx - 400, cy - 150, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(6000);
    out.push(`pan${p} ${treeRssMb(pid)}`);
  }
  console.log(`MEM: ${out.join(' | ')} MB`);
  await browser.close();
});
