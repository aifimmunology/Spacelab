import { expect, type Locator, type Page } from '@playwright/test';
import { PNG } from 'pngjs';

// Shared journeys for the e2e specs. WebGL output is asserted with pixel
// heuristics (variance / before-after difference) — never golden images, which
// are flaky across GPU/SwiftShader versions.

export const TONSIL = 'Synthetic Tonsil'; // allen (*-spatial-viz.zarr) format
export const SPLEEN = 'Synthetic Spleen'; // scverse SpatialData store

// The fixture's manifest "segmentations" entry (tests/fixtures/generate_fixture.py)
// and the name the tissue's own outlines are listed under.
export const ALT_SEGMENTATION = 'Alternative segmentation';
export const DEFAULT_SEGMENTATION = 'Xenium segmentations';
export const CELL_TYPES = ['T cell', 'B cell', 'Macrophage'];

export function pixelStats(buffer: Buffer): { stddev: number; mean: number } {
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

export async function canvasShot(page: Page): Promise<Buffer> {
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();
  return canvas.screenshot();
}

// Waits for the canvas to differ from `before`: rendering is asynchronous
// (workers, tile fetches, debounced rebuilds), so a fixed sleep either wastes
// time or flakes.
export async function expectCanvasChange(page: Page, before: Buffer, message: string) {
  await expect
    .poll(async () => !(await canvasShot(page)).equals(before), { message, timeout: 30_000 })
    .toBe(true);
}

export async function openTissue(page: Page, name: string): Promise<void> {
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

// --- Sidebar ---

type Layer = 'Tissue image layer' | 'Cells layer' | 'Transcripts layer';

// The layer buttons toggle their section, so only click when it isn't showing.
export async function openLayer(page: Page, layer: Layer, marker: Locator): Promise<void> {
  if (!(await marker.isVisible())) await page.getByRole('button', { name: layer }).click();
  await expect(marker).toBeVisible();
}

export const settingsHeading = (page: Page) =>
  page.getByRole('heading', { name: 'Settings', exact: true });

export async function openSettings(page: Page): Promise<void> {
  if (!(await settingsHeading(page).isVisible())) {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
  }
  await expect(settingsHeading(page)).toBeVisible();
}

export async function closeSettings(page: Page): Promise<void> {
  if (await settingsHeading(page).isVisible()) {
    await page.getByRole('button', { name: 'Close settings' }).click();
  }
  await expect(settingsHeading(page)).not.toBeVisible();
}

// MUI select / autocomplete inputs, found by their visible label.
export const labelledCombobox = (page: Page, label: string) =>
  page.locator('.MuiFormControl-root').filter({ hasText: label }).getByRole('combobox');

export async function pickOption(page: Page, label: string, option: string): Promise<void> {
  await labelledCombobox(page, label).click();
  await page.getByRole('option', { name: option, exact: true }).click();
  await page.keyboard.press('Escape');
}

// --- Cells layer ---

export const segmentationSelect = (page: Page) => labelledCombobox(page, 'Segmentation');
export const annotationInput = (page: Page) => labelledCombobox(page, 'Cell annotations');

export async function openCells(page: Page): Promise<void> {
  await openLayer(page, 'Cells layer', annotationInput(page));
}

export async function chooseSegmentation(page: Page, name: string): Promise<void> {
  await openCells(page);
  if ((await segmentationSelect(page).textContent()) !== name) {
    await pickOption(page, 'Segmentation', name);
  }
  await expect(segmentationSelect(page)).toHaveText(name);
}

export async function chooseAnnotation(page: Page, name: string): Promise<void> {
  await openCells(page);
  await pickOption(page, 'Cell annotations', name);
  await expect(annotationInput(page)).toHaveValue(name);
}

// Both of the cells layer's loading states are gone (geometry, then coloring).
export async function expectCellsSettled(page: Page): Promise<void> {
  await expect(page.getByText(/Loading cell polygons|Loading cells\.\.\./)).toHaveCount(0, {
    timeout: 30_000,
  });
}

// --- Transcripts layer ---

export const genesInput = (page: Page) => labelledCombobox(page, 'Genes');

export async function openTranscripts(page: Page): Promise<void> {
  await openLayer(page, 'Transcripts layer', genesInput(page));
}

export async function addGene(page: Page, gene: string): Promise<void> {
  await openTranscripts(page);
  await genesInput(page).click();
  await page.getByRole('option', { name: gene, exact: true }).click();
  await page.keyboard.press('Escape');
}

export const viewTranscriptsAs = (page: Page) => page.getByRole('group', { name: 'View genes as' });

// Fails the test on any page error or console error, except the 404s the app
// expects while discovering files over HTTP (which can't list directories):
// zarrita probing .zarray/.zgroup/.zattrs/zarr.json to detect the store format,
// and the SpatialData reader probing for a parquet element's part.<i>.parquet
// files (spatialdata writes points as a directory of parts).
export function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(String(err)));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const url = msg.location().url ?? '';
    const expected404 =
      msg.text().includes('404') &&
      (/\.(zarray|zgroup|zattrs)|zarr\.json/.test(url) ||
        /\.parquet\/(part\.\d+\.parquet)?$/.test(url));
    if (!expected404) errors.push(`${msg.text()} (${url})`);
  });
  return errors;
}

// The gene list's header, e.g. "2 genes · 12,345 transcripts". The transcript count
// only appears once the selected genes' data has loaded.
export function totalTranscripts(page: Page) {
  return page.getByText(/^\d+ genes? · [1-9][\d,]* transcripts$/);
}

// A selected gene's row in the transcripts menu: clicking its name shows that gene
// alone (Points) or colors the cells by it (Expression).
export const geneRowName = (page: Page, gene: string) =>
  page.getByText(gene, { exact: true }).first();

// The marker on the gene shown alone; its tooltip text is its accessible name.
export const highlightedGene = (page: Page) => page.getByLabel('Highlighted');

// The Paired view's "use in the pair" checkbox on a gene's row.
export const pairCheckbox = (page: Page, gene: string) =>
  page.getByRole('checkbox', { name: `Pair ${gene}` });
