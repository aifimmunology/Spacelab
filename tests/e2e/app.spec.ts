import { expect, type Page, test } from '@playwright/test';
import { PNG } from 'pngjs';

// End-to-end journeys against the synthetic fixture (see
// tests/fixtures/FIXTURE_CONTRACT.md). WebGL output is asserted with pixel
// heuristics (variance / before-after difference) — never golden images, which
// are flaky across GPU/SwiftShader versions.

const TONSIL = 'Synthetic Tonsil';
const SPLEEN = 'Synthetic Spleen';

function pixelStats(buffer: Buffer): { stddev: number; mean: number } {
  const png = PNG.sync.read(buffer);
  const { data } = png; // RGBA
  const n = data.length / 4;
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) {
    sum += (data[i] + data[i + 1] + data[i + 2]) / 3;
  }
  const mean = sum / n;
  let varSum = 0;
  for (let i = 0; i < data.length; i += 4) {
    const v = (data[i] + data[i + 1] + data[i + 2]) / 3;
    varSum += (v - mean) ** 2;
  }
  return { stddev: Math.sqrt(varSum / n), mean };
}

async function canvasShot(page: Page): Promise<Buffer> {
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();
  return canvas.screenshot();
}

async function openTissue(page: Page, name: string): Promise<void> {
  await page.goto('/');
  // scope to the tissue card containing this exact heading
  const card = page.locator('.MuiCard-root').filter({ has: page.getByText(name, { exact: true }) });
  await card.getByRole('button', { name: 'Load Tissue' }).click();
  // the viewer is up once the deck.gl canvas exists and the scale bar renders
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/μm|mm/).first()).toBeVisible({ timeout: 30_000 });
  // give deck.gl a beat to draw the first frame
  await page.waitForTimeout(1500);
}

test.describe('landing page', () => {
  test('lists both fixture tissues with metadata', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText(TONSIL, { exact: true })).toBeVisible();
    await expect(page.getByText(SPLEEN, { exact: true })).toBeVisible();
    await expect(page.getByText('300 Cells', { exact: true })).toBeVisible();
    await expect(page.getByText('250 Cells', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Load Tissue' })).toHaveCount(2);
  });

  test('metadata filter chips narrow the tissue list', async ({ page }) => {
    await page.goto('/');
    await page.getByText('Mouse', { exact: true }).first().click();
    await expect(page.getByText(SPLEEN, { exact: true })).toBeVisible();
    await expect(page.getByText(TONSIL, { exact: true })).not.toBeVisible();
  });
});

test.describe('tissue viewer', () => {
  test('renders a non-blank WebGL canvas', async ({ page }) => {
    await openTissue(page, TONSIL);
    const { stddev } = pixelStats(await canvasShot(page));
    // a blank/black canvas has stddev ~0; the synthetic image has structure
    expect(stddev).toBeGreaterThan(5);
  });

  test('selecting a cell annotation changes the rendered pixels', async ({ page }) => {
    await openTissue(page, TONSIL);
    const before = await canvasShot(page);

    await page.getByRole('button', { name: 'Cells layer' }).click();
    await page.getByRole('combobox').first().click();
    await page.getByRole('option', { name: 'cell_type' }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByText('Total cell polygons: 300')).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);

    const after = await canvasShot(page);
    expect(before.equals(after)).toBe(false);
    // legend shows all three synthetic categories
    for (const cat of ['T cell', 'B cell', 'Macrophage']) {
      await expect(page.getByText(cat, { exact: false }).first()).toBeVisible();
    }
  });

  test('selecting a gene renders transcript points', async ({ page }) => {
    await openTissue(page, TONSIL);
    const before = await canvasShot(page);

    await page.getByRole('button', { name: 'Transcripts layer' }).click();
    await page.getByRole('combobox').first().click();
    await page.getByRole('option', { name: 'GENEA', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByText(/Total transcripts: \d+/)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);

    const after = await canvasShot(page);
    expect(before.equals(after)).toBe(false);
  });

  test('selecting gene heatmap renders a heatmap', async ({ page }) => {
    await openTissue(page, TONSIL);

    await page.getByRole('button', { name: 'Transcripts layer' }).click();
    // need to select a gene first from points
    await page.getByRole('combobox').first().click();
    await page.getByRole('option', { name: 'GENEA', exact: true }).click();
    await page.keyboard.press('Escape');

    const before = await canvasShot(page);
    await page.getByRole('button', { name: 'Heatmap', exact: true }).click();
    await expect(page.getByText(/Heatmap view/)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);

    const after = await canvasShot(page);
    expect(before.equals(after)).toBe(false);

  })

  test('no console errors while loading a tissue', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      // zarrita probes .zarray/.zgroup/.zattrs/zarr.json to auto-detect the
      // store format and read optional attrs, so 404 resource errors on those
      // paths are expected noise.
      const url = msg.location().url ?? '';
      const isZarrProbe404 =
        msg.text().includes('404') && /\.(zarray|zgroup|zattrs)|zarr\.json/.test(url);
      if (!isZarrProbe404) errors.push(`${msg.text()} (${url})`);
    });
    await openTissue(page, SPLEEN);
    expect(errors).toEqual([]);
  });
});

test.describe('share links', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  test('share URL restores the tissue view in a fresh context', async ({ page, browser }) => {
    await openTissue(page, TONSIL);

    // Share menu -> copy link puts the share URL on the clipboard
    await page.getByRole('button', { name: 'Share' }).click();
    await page.getByRole('menuitem', { name: /Copy sharable link/ }).click();
    await expect(page.getByText('Link copied')).toBeVisible();
    const shareUrl = await page.evaluate(() => navigator.clipboard.readText());
    expect(shareUrl).toContain('share=');

    const context = await browser.newContext();
    const fresh = await context.newPage();
    // rewrite to this run's base URL (SHARE_BASE may differ from the test origin)
    const target = new URL(shareUrl);
    const local = new URL(page.url());
    target.protocol = local.protocol;
    target.host = local.host;
    await fresh.goto(target.toString());

    // shared view skips the landing page and opens the viewer directly
    await expect(fresh.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
    await expect(fresh.getByRole('button', { name: 'Load Tissue' })).toHaveCount(0);
    await context.close();
  });
});

test.describe('data serving', () => {
  test('health and zarr endpoints answer from the browser context', async ({ page }) => {
    await page.goto('/');
    const results = await page.evaluate(async () => {
      const paths = [
        '/health',
        '/tissue-set-manifest.json',
        '/synthetic-tissue-01-spatial-viz.zarr/0/.zattrs',
        '/synthetic-tissue-01-spatial-viz.zarr/cells/.zattrs',
      ];
      const out: Record<string, number> = {};
      for (const p of paths) {
        out[p] = (await fetch(p)).status;
      }
      return out;
    });
    for (const status of Object.values(results)) {
      expect(status).toBe(200);
    }
  });
});
