import { type Browser, expect, type Page, test } from '@playwright/test';
import {
  addGene,
  annotationInput,
  ALT_SEGMENTATION,
  CELL_TYPES,
  canvasShot,
  chooseAnnotation,
  expectCanvasChange,
  chooseSegmentation,
  collectErrors,
  DEFAULT_SEGMENTATION,
  expectCellsSettled,
  openCells,
  openTissue,
  pixelStats,
  SPLEEN,
  segmentationSelect,
  TONSIL,
  totalTranscripts,
  geneRowName,
  genesInput,
  highlightedGene,
  openTranscripts,
  viewTranscriptsAs,
} from './helpers';

// End-to-end journeys against the synthetic fixture (see
// tests/fixtures/FIXTURE_CONTRACT.md): the landing page, a smoke pass over the
// viewer, share links and data serving. Every data-layer menu permutation is in
// layers.spec.ts.

// Page size is a module constant read from the URL at import, so pagination is
// driven by a deep link rather than by padding the fixture (the python contract
// tests require one on-disk zarr dir per manifest key).
const PAGE_SIZE_PARAM = 'tissuePageSize';

const searchBox = (page: Page) => page.getByRole('textbox', { name: 'Search tissues' });
const pageNav = (page: Page) => page.getByRole('navigation', { name: 'Tissue pages' });
// The floating bubble at the bottom holds the pager and the result count together.
const bubble = (page: Page) => page.locator('.MuiPaper-root').filter({ hasText: /tissues?$/ });

// Both side panels start closed; their toggles live in the search bubble. Only the
// sidebar's chips are clickable, so they are the only ones with role="button" —
// card chips carry no role, which makes this locator unambiguous.
const filterChip = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function openFilters(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Show filters' }).click();
  await expect(page.getByRole('button', { name: 'Hide filters' })).toBeVisible();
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
    await openFilters(page);
    await filterChip(page, 'Mouse').click();
    await expect(page.getByText(SPLEEN, { exact: true })).toBeVisible();
    await expect(page.getByText(TONSIL, { exact: true })).not.toBeVisible();
  });

  test('type-to-search narrows the tissue list', async ({ page }) => {
    await page.goto('/');
    await searchBox(page).fill('Spleen');
    await expect(page.getByText(SPLEEN, { exact: true })).toBeVisible();
    await expect(page.getByText(TONSIL, { exact: true })).not.toBeVisible();
    await expect(page.getByRole('button', { name: 'Load Tissue' })).toHaveCount(1);
  });

  test('search matches metadata values and sample info, not just the label', async ({ page }) => {
    await page.goto('/');
    // 'Mouse' lives only in filterableMetadata, and typing is not clicking the chip
    await searchBox(page).fill('Mouse');
    await expect(page.getByText(SPLEEN, { exact: true })).toBeVisible();
    await expect(page.getByText(TONSIL, { exact: true })).not.toBeVisible();

    // token-AND spanning a sampleInfo label and its value
    await searchBox(page).fill('seed 202');
    await expect(page.getByText(SPLEEN, { exact: true })).toBeVisible();
    await expect(page.getByText(TONSIL, { exact: true })).not.toBeVisible();
  });

  test('search matches the cell count', async ({ page }) => {
    await page.goto('/');
    await searchBox(page).fill('250');
    await expect(page.getByText(SPLEEN, { exact: true })).toBeVisible();
    await expect(page.getByText(TONSIL, { exact: true })).not.toBeVisible();
  });

  test('a single tissue card is centered in the grid', async ({ page }) => {
    await page.goto('/');
    await searchBox(page).fill('Spleen');
    await expect(page.getByRole('button', { name: 'Load Tissue' })).toHaveCount(1);
    const card = page
      .locator('.MuiCard-root')
      .filter({ has: page.getByText(SPLEEN, { exact: true }) });
    const cardBox = await card.boundingBox();
    const gridBox = await card.locator('..').boundingBox();
    if (!cardBox || !gridBox) throw new Error('card or grid not laid out');
    const cardCenter = cardBox.x + cardBox.width / 2;
    const gridCenter = gridBox.x + gridBox.width / 2;
    expect(Math.abs(cardCenter - gridCenter)).toBeLessThan(2);
  });

  test('a description cut short opens in full from More', async ({ page }) => {
    await page.goto('/');
    const card = (name: string) =>
      page.locator('.MuiCard-root').filter({ has: page.getByText(name, { exact: true }) });
    // The fixture's spleen description runs past the card's two lines; the tonsil's fits.
    await expect(
      card(TONSIL).getByRole('button', { name: 'Show the full description' }),
    ).toHaveCount(0);
    await card(SPLEEN).getByRole('button', { name: 'Show the full description' }).click();
    const popover = page.getByRole('dialog', { name: 'Description' });
    await expect(popover).toHaveText(
      'Deterministic synthetic spleen dataset for tests, as a scverse SpatialData store (250 cells).',
    );
    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);
  });

  test('clearing the search restores the full list', async ({ page }) => {
    await page.goto('/');
    await searchBox(page).fill('Spleen');
    await expect(page.getByRole('button', { name: 'Load Tissue' })).toHaveCount(1);
    await page.getByRole('button', { name: 'Clear search', exact: true }).click();
    await expect(page.getByText(TONSIL, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Load Tissue' })).toHaveCount(2);
  });

  test('Escape clears the search', async ({ page }) => {
    await page.goto('/');
    await searchBox(page).fill('Spleen');
    await expect(page.getByRole('button', { name: 'Load Tissue' })).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(searchBox(page)).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Load Tissue' })).toHaveCount(2);
  });

  test('search and metadata chips compose into a combined empty state', async ({ page }) => {
    await page.goto('/');
    // Mouse keeps only the Spleen, then search for the tissue it excluded
    await openFilters(page);
    await filterChip(page, 'Mouse').click();
    await searchBox(page).fill('Tonsil');
    await expect(page.getByText('No tissues match your search and filters')).toBeVisible();
    await expect(page.getByText(/1 tissue matches the search without the filters/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Load Tissue' })).toHaveCount(0);

    // The field's X and the empty state's button are both on screen here; they must
    // not share an accessible name, or a screen reader announces two identical ones.
    await expect(page.getByRole('button', { name: 'Clear search', exact: true })).toHaveCount(1);
    // Recovering from the empty state keeps the filter and drops only the search
    await page.getByRole('button', { name: 'Clear search term' }).click();
    await expect(page.getByText(SPLEEN, { exact: true })).toBeVisible();
    await expect(page.getByText(TONSIL, { exact: true })).not.toBeVisible();
  });

  test('the filters panel starts closed and opens from the search bubble', async ({ page }) => {
    await page.goto('/');
    // closed by default, and the only way in is the toggle beside the search field
    await expect(page.getByRole('heading', { name: 'Filters' })).not.toBeVisible();
    await expect(page.getByRole('button', { name: 'Show filters' })).toBeVisible();

    await openFilters(page);
    await expect(page.getByRole('heading', { name: 'Filters' })).toBeVisible();

    // an active filter is advertised on the toggle, so a closed panel cannot hide it
    await filterChip(page, 'Mouse').click();
    await page.getByRole('button', { name: 'Hide filters' }).click();
    await expect(page.getByRole('heading', { name: 'Filters' })).not.toBeVisible();
    await expect(page.locator('.MuiBadge-badge').getByText('1')).toBeVisible();
    await expect(page.getByText(SPLEEN, { exact: true })).toBeVisible();
    await expect(page.getByText(TONSIL, { exact: true })).not.toBeVisible();
  });

  test('the count stays in the bubble when there is only one page', async ({ page }) => {
    await page.goto('/');
    await expect(pageNav(page)).toHaveCount(0);
    // the bubble survives without the pager, carrying just the count and no divider
    await expect(bubble(page).getByText('2 tissues', { exact: true })).toBeVisible();
    await expect(bubble(page).locator('.MuiDivider-vertical')).toHaveCount(0);
  });

  test('paginates the tissue list and keeps every page reachable', async ({ page }) => {
    await page.goto(`/?${PAGE_SIZE_PARAM}=1`);
    await expect(page.getByRole('button', { name: 'Load Tissue' })).toHaveCount(1);
    await expect(pageNav(page)).toBeVisible();
    // pager, divider and count share one bubble, in that order
    const bar = bubble(page);
    await expect(bar.getByRole('navigation', { name: 'Tissue pages' })).toBeVisible();
    await expect(bar.locator('.MuiDivider-vertical')).toBeVisible();
    // regex, not the literal en dash — a dash change should fail a unit test, not this
    await expect(bar.getByText(/of 2 tissues/)).toBeVisible();
    await expect(page.getByText(TONSIL, { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Go to page 2' }).click();
    await expect(page.getByText(SPLEEN, { exact: true })).toBeVisible();
    await expect(page.getByText(TONSIL, { exact: true })).not.toBeVisible();
  });

  test('search spans every page', async ({ page }) => {
    await page.goto(`/?${PAGE_SIZE_PARAM}=1`);
    await expect(page.getByText(TONSIL, { exact: true })).toBeVisible();
    // the Spleen is on page 2, so this only passes if search sees the whole set
    await searchBox(page).fill('Spleen');
    await expect(page.getByText(SPLEEN, { exact: true })).toBeVisible();
    await expect(pageNav(page)).toHaveCount(0);
  });

  test('metadata chips span every page', async ({ page }) => {
    await page.goto(`/?${PAGE_SIZE_PARAM}=1`);
    await expect(page.getByText(TONSIL, { exact: true })).toBeVisible();
    await openFilters(page);
    await filterChip(page, 'Mouse').click();
    await expect(page.getByText(SPLEEN, { exact: true })).toBeVisible();
  });

  test('only the current page thumbnails are requested', async ({ page }) => {
    // The only test that proves off-page images are never fetched — every other
    // test counts cards, which would still pass if someone prefetched page 2.
    const thumbs: string[] = [];
    page.on('request', (r) => {
      if (r.url().includes('/thumbnail.png')) thumbs.push(r.url());
    });

    await page.goto(`/?${PAGE_SIZE_PARAM}=1`);
    await expect(page.getByText(TONSIL, { exact: true })).toBeVisible();
    await expect.poll(() => thumbs.length, { timeout: 10_000 }).toBe(1);
    expect(thumbs[0]).toContain('synthetic-tissue-01');

    await page.getByRole('button', { name: 'Go to page 2' }).click();
    await expect(page.getByText(SPLEEN, { exact: true })).toBeVisible();
    await expect.poll(() => thumbs.length, { timeout: 10_000 }).toBe(2);
    expect(thumbs[1]).toContain('synthetic-tissue-02');
    expect(new Set(thumbs).size).toBe(2);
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

    await chooseAnnotation(page, 'cell_type');
    await expectCellsSettled(page);
    await page.waitForTimeout(1500);

    const after = await canvasShot(page);
    expect(before.equals(after)).toBe(false);
    // legend shows all three synthetic categories
    for (const cat of CELL_TYPES) {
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
    await expect(totalTranscripts(page)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);

    const after = await canvasShot(page);
    expect(before.equals(after)).toBe(false);
  });

  test('clicking a gene shows only that gene', async ({ page }) => {
    await openTissue(page, TONSIL);

    await page.getByRole('button', { name: 'Transcripts layer' }).click();
    for (const gene of ['GENEA', 'GENEB']) {
      await page.getByRole('combobox').first().click();
      await page.getByRole('option', { name: gene, exact: true }).click();
    }
    await page.keyboard.press('Escape');
    await expect(totalTranscripts(page)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);

    const before = await canvasShot(page);
    await geneRowName(page, 'GENEA').click();
    await expect(highlightedGene(page)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);

    const after = await canvasShot(page);
    expect(before.equals(after)).toBe(false);
  });

  test('the gene count row stays in view while the gene list scrolls', async ({ page }) => {
    // Short enough that the genes below don't all fit.
    await page.setViewportSize({ width: 1280, height: 520 });
    await openTissue(page, TONSIL);
    await openTranscripts(page);
    const genes = Array.from({ length: 10 }, (_, i) => `GENE${String.fromCharCode(65 + i)}`);
    for (const gene of genes) {
      await genesInput(page).click();
      await page.getByRole('option', { name: gene, exact: true }).click();
    }
    await page.keyboard.press('Escape');

    const count = page.getByText(/^10 genes/);
    const newGroup = page.getByRole('button', { name: 'New group' });
    await expect(count).toBeVisible();
    const before = { count: await count.boundingBox(), button: await newGroup.boundingBox() };
    const firstRow = (await geneRowName(page, genes[0]).boundingBox())?.y ?? 0;

    await geneRowName(page, genes[genes.length - 1]).scrollIntoViewIfNeeded();
    // The list moved under the row, which didn't.
    await expect
      .poll(async () => (await geneRowName(page, genes[0]).boundingBox())?.y ?? 0)
      .toBeLessThan(firstRow);
    await expect(count).toBeInViewport();
    await expect(newGroup).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Clear all' })).toBeInViewport();
    expect(await count.boundingBox()).toEqual(before.count);
    expect(await newGroup.boundingBox()).toEqual(before.button);
  });

  test('Scores keeps its options and Calculate in view while only the genes scroll', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 700 });
    await openTissue(page, TONSIL);
    await openTranscripts(page);
    const genes = Array.from({ length: 14 }, (_, i) => `GENE${String.fromCharCode(65 + i)}`);
    for (const gene of genes) {
      await genesInput(page).click();
      await page.getByRole('option', { name: gene, exact: true }).click();
    }
    await page.keyboard.press('Escape');
    await viewTranscriptsAs(page).getByRole('button', { name: 'Gene scores' }).click();

    const scoreAs = page.getByText('Score genes as');
    const calculate = page.getByRole('button', { name: 'Calculate gene scores' });
    const bulkEdit = page.getByRole('button', { name: 'Bulk edit' });
    await expect(calculate).toBeVisible();
    // The mode switch animates in; measure once it has settled.
    await page.waitForTimeout(1000);
    const before = {
      scoreAs: await scoreAs.boundingBox(),
      calculate: await calculate.boundingBox(),
      bulkEdit: await bulkEdit.boundingBox(),
    };
    const firstRow = (await geneRowName(page, genes[0]).boundingBox())?.y ?? 0;

    await geneRowName(page, genes[genes.length - 1]).scrollIntoViewIfNeeded();
    // The genes moved under the controls, which didn't.
    await expect
      .poll(async () => (await geneRowName(page, genes[0]).boundingBox())?.y ?? 0)
      .toBeLessThan(firstRow);
    await expect(scoreAs).toBeInViewport();
    await expect(calculate).toBeInViewport();
    await expect(bulkEdit).toBeInViewport();
    expect(await scoreAs.boundingBox()).toEqual(before.scoreAs);
    expect(await calculate.boundingBox()).toEqual(before.calculate);
    expect(await bulkEdit.boundingBox()).toEqual(before.bulkEdit);
  });

  test('switching tissue closes an open group editor', async ({ page }) => {
    await openTissue(page, TONSIL);
    await openTranscripts(page);
    await page.getByRole('button', { name: 'New group' }).click();
    await page.getByLabel('Group name').fill('My markers');
    await page.getByRole('combobox', { name: 'Add genes to group' }).click();
    await page.getByRole('option', { name: 'GENEA', exact: true }).click();
    await page.getByRole('button', { name: 'Save group' }).click();
    await page.getByRole('button', { name: 'Edit My markers' }).click();
    await expect(page.getByText('Edit gene group')).toBeVisible();

    // To another tissue and back: its group form must not still be open for a group
    // the other tissue never had.
    await page.getByRole('button', { name: 'Gallery' }).click();
    const card = page
      .locator('.MuiCard-root')
      .filter({ has: page.getByText(SPLEEN, { exact: true }) });
    await card.getByRole('button', { name: 'Load Tissue' }).click();
    await expect(page.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
    await openTranscripts(page);
    await expect(page.getByText('Edit gene group')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Edit My markers' })).toHaveCount(0);
  });

  test('a folded gene group marks the gene shown alone inside it', async ({ page }) => {
    await openTissue(page, TONSIL);
    await openTranscripts(page);
    await page.getByRole('button', { name: 'New group' }).click();
    await page.getByLabel('Group name').fill('My markers');
    for (const gene of ['GENEA', 'GENEB']) {
      await page.getByRole('combobox', { name: 'Add genes to group' }).click();
      await page.getByRole('option', { name: gene, exact: true }).click();
    }
    await page.getByRole('button', { name: 'Save group' }).click();
    await page.getByLabel('Toggle all My markers genes').check();

    await geneRowName(page, 'GENEA').click();
    await expect(highlightedGene(page)).toBeVisible({ timeout: 30_000 });
    // Open, the group's own header already says where the lit gene is.
    await expect(page.getByLabel('GENEA is shown alone')).toBeVisible();

    // Folded, the row is gone but the header keeps the marker, so the gene can be found again.
    await page.getByRole('button', { name: 'Collapse My markers' }).click();
    await expect(highlightedGene(page)).toHaveCount(0);
    await expect(page.getByLabel('GENEA is shown alone')).toBeVisible();

    // Clicking the gene again turns the highlight off, and the header's marker with it.
    await page.getByRole('button', { name: 'Expand My markers' }).click();
    await geneRowName(page, 'GENEA').click();
    await expect(page.getByLabel('GENEA is shown alone')).toHaveCount(0);
  });

  for (const tissue of [TONSIL, SPLEEN]) {
    test(`no console errors while loading ${tissue}`, async ({ page }) => {
      const errors = collectErrors(page);
      await openTissue(page, tissue);
      expect(errors).toEqual([]);
    });
  }
});

const gradientButton = (page: Page) =>
  page.getByRole('button', { name: 'Gradient tool', exact: true });
const lineArea = (page: Page) => page.getByLabel('Line drawing area');

// Clicks points on the drawing overlay, as fractions of its size. The overlay spans the
// whole canvas, under the sidebar too, so keep x past ~0.4 (where the tissue starts).
async function clickLine(page: Page, points: [number, number][]): Promise<void> {
  const box = await lineArea(page).boundingBox();
  if (!box) throw new Error('no line drawing area');
  for (const [fx, fy] of points) {
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
  }
}

test.describe('gradient tool', () => {
  test('asks for genes from the Transcripts menu first', async ({ page }) => {
    await openTissue(page, TONSIL);
    await expect(gradientButton(page)).toBeEnabled({ timeout: 30_000 });
    await gradientButton(page).click();
    await expect(page.getByText(/Add genes in the Transcripts menu first/)).toBeVisible();
    // Genes are not needed to draw the line.
    await expect(page.getByRole('button', { name: 'Draw line' })).toBeEnabled({ timeout: 30_000 });
    // How to use this tool says where the band and bins are set, and links there.
    await expect(page.getByText(/Band width 50 µm, bins of 25 µm/)).toBeHidden();
    await page.getByRole('button', { name: 'How to use this tool' }).click();
    await expect(page.getByText(/Band width 50 µm, bins of 25 µm/)).toBeVisible();
    await page.getByRole('button', { name: 'settings', exact: true }).click();
    await expect(page.getByRole('slider', { name: 'Bin size' })).toBeVisible();
    await page.getByRole('button', { name: 'Open the Transcripts menu' }).click();
    await expect(genesInput(page)).toBeVisible();
  });

  for (const tissue of [TONSIL, SPLEEN]) {
    test(`${tissue}: a drawn line charts a gene along it`, async ({ page }) => {
      const errors = collectErrors(page);
      await openTissue(page, tissue);
      await addGene(page, 'GENEA');
      await gradientButton(page).click();
      // The genes are listed only once there is a line.
      const geneRow = page.getByRole('button', { name: 'Plot GENEA along the line' });
      await expect(geneRow).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Draw line' })).toBeEnabled({
        timeout: 30_000,
      });
      const before = await canvasShot(page);

      await page.getByRole('button', { name: 'Draw line' }).click();
      await clickLine(page, [
        [0.42, 0.55],
        [0.52, 0.4],
        [0.64, 0.55],
      ]);
      await page.keyboard.press('Enter');
      await expect(lineArea(page)).toHaveCount(0);
      await expect(page.getByText(/cells? · [0-9,]+ µm distance/)).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole('button', { name: 'Download the gradient' })).toBeEnabled({
        timeout: 30_000,
      });
      await expectCanvasChange(page, before, 'the line and its chart should be drawn');
      await expect(geneRow).toHaveAttribute('aria-pressed', 'true');
      expect(errors).toEqual([]);
    });
  }

  test('a line finishes itself at the fifth point', async ({ page }) => {
    await openTissue(page, TONSIL);
    await addGene(page, 'GENEA');
    await gradientButton(page).click();
    // The drawing help under the draw button starts collapsed, and expands.
    const help = page.getByRole('button', { name: 'How to use this tool' });
    await expect(help).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByText(/up to 5 points/)).toBeHidden();
    await help.click();
    await expect(page.getByText(/up to 5 points/)).toBeVisible();
    await expect(page.getByText(/not kept in saved views, share links or presets/)).toBeVisible();
    await help.click();
    await expect(page.getByText(/up to 5 points/)).toBeHidden();
    await page.getByRole('button', { name: 'Draw line' }).click();
    await clickLine(page, [
      [0.42, 0.5],
      [0.47, 0.4],
      [0.52, 0.5],
      [0.57, 0.4],
    ]);
    await expect(lineArea(page)).toBeVisible();
    await clickLine(page, [[0.62, 0.5]]);
    await expect(lineArea(page)).toHaveCount(0);
    await expect(page.getByText(/cells? · [0-9,]+ µm distance/)).toBeVisible({ timeout: 30_000 });
  });

  test('settings hold the band, bins, grid lines and chart colors', async ({ page }) => {
    await openTissue(page, TONSIL);
    await addGene(page, 'GENEA');
    await gradientButton(page).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByRole('slider', { name: 'Bin size' })).toHaveAttribute(
      'aria-valuenow',
      '25',
    );
    await expect(page.getByRole('slider', { name: 'Line width' })).toHaveAttribute(
      'aria-valuenow',
      '50',
    );
    const grid = page.getByRole('switch', { name: 'Grid lines at the bin edges' });
    await expect(grid).toBeChecked();
    await expect(page.getByRole('slider', { name: 'Chart background opacity' })).toHaveAttribute(
      'aria-valuenow',
      '75',
    );
    await expect(page.getByRole('button', { name: 'Change axis and label color' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Change chart background color' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Change band outline color' })).toBeVisible();
  });

  test('the help drawer describes the lasso and gradient tools', async ({ page }) => {
    await openTissue(page, TONSIL);
    await page.getByRole('button', { name: 'Help' }).click();
    await expect(page.getByText('Gradient tool', { exact: true })).toBeVisible();
    await expect(page.getByText(/chart how a gene's expression changes along it/)).toBeVisible();
    await expect(page.getByText('Lasso Select', { exact: true })).toBeVisible();
    await expect(page.getByText(/select the cells inside it/)).toBeVisible();
  });

  test('cell types: asks for a Cells layer annotation', async ({ page }) => {
    await openTissue(page, TONSIL);
    await expect(gradientButton(page)).toBeEnabled({ timeout: 30_000 });
    await gradientButton(page).click();
    // No genes needed in this mode.
    await page.getByRole('button', { name: 'Chart cell types' }).click();
    await expect(page.getByText(/Select a cell annotation in the Cells layer/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Draw line' })).toBeVisible();
    await page.getByRole('button', { name: 'Open the Cells menu' }).click();
    await expect(annotationInput(page)).toBeVisible();
  });

  test('cell types: a drawn line charts the categories, stacked or as lines', async ({ page }) => {
    const errors = collectErrors(page);
    await openTissue(page, TONSIL);
    await chooseAnnotation(page, 'cell_type');
    await gradientButton(page).click();
    await page.getByRole('button', { name: 'Chart cell types' }).click();
    await expect(page.getByRole('button', { name: 'Draw line' })).toBeEnabled({
      timeout: 30_000,
    });
    await page.getByRole('button', { name: 'Draw line' }).click();
    await clickLine(page, [
      [0.42, 0.55],
      [0.52, 0.4],
      [0.64, 0.55],
    ]);
    await page.keyboard.press('Enter');
    await expect(page.getByText(/cells? · [0-9,]+ µm distance/)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('list', { name: 'Cell types along the line' })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByRole('button', { name: 'Download the gradient' })).toBeEnabled();

    // Lines by default; the style is set in the settings.
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByRole('button', { name: 'One line per cell type' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const lines = await canvasShot(page);
    await page.getByRole('button', { name: 'Stacked proportions' }).click();
    await expectCanvasChange(page, lines, 'the stacked style should redraw the chart');

    // Each type has a checkbox, as in the Cells layer: unchecking one leaves it out of the
    // chart; Uncheck all and Check all set every one.
    const boxes = page.getByRole('checkbox', { name: /^Show .+ along the line$/ });
    const firstType = boxes.first();
    await expect(firstType).toBeChecked();
    const all = await canvasShot(page);
    await firstType.uncheck();
    await expectCanvasChange(page, all, 'unchecking a type should leave it out of the chart');
    await expect(boxes.nth(1)).toBeChecked();
    await page.getByRole('button', { name: 'Check all' }).click();
    await expect(firstType).toBeChecked();
    await page.getByRole('button', { name: 'Uncheck all' }).click();
    for (const box of await boxes.all()) await expect(box).not.toBeChecked();
    await page.getByRole('button', { name: 'Check all' }).click();
    for (const box of await boxes.all()) await expect(box).toBeChecked();
    expect(errors).toEqual([]);
  });

  test('cell types: a continuous annotation is charted as its mean', async ({ page }) => {
    await openTissue(page, TONSIL);
    await chooseAnnotation(page, 'score');
    await gradientButton(page).click();
    await page.getByRole('button', { name: 'Chart cell types' }).click();
    // The list's header says how it is charted.
    await expect(page.getByText('mean ± SE')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Draw line' })).toBeEnabled({
      timeout: 30_000,
    });
    await page.getByRole('button', { name: 'Draw line' }).click();
    await clickLine(page, [
      [0.42, 0.5],
      [0.6, 0.5],
    ]);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Download the gradient' })).toBeEnabled({
      timeout: 30_000,
    });
  });

  test('the band width, in the settings, is capped at 500 µm, the bin size at 250 µm', async ({
    page,
  }) => {
    await openTissue(page, TONSIL);
    await addGene(page, 'GENEA');
    await gradientButton(page).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const slider = page.getByRole('slider', { name: 'Line width' });
    await expect(slider).toHaveAttribute('aria-valuemax', '500');
    await expect(page.getByText(/Max 500 µm/)).toBeVisible();
    await expect(page.getByRole('slider', { name: 'Bin size' })).toHaveAttribute(
      'aria-valuemax',
      '250',
    );
    await expect(page.getByText(/Max 250 µm/)).toBeVisible();
    await expect(page.getByRole('slider', { name: 'Bin size' })).toHaveAttribute(
      'aria-valuenow',
      '25',
    );
  });
});

// Share menu -> copy link, then open that URL in a new browser context.
async function openShareLinkFresh(page: Page, browser: Browser) {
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
  return { fresh, context };
}

test.describe('share links', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  test('share URL restores the tissue view in a fresh context', async ({ page, browser }) => {
    await openTissue(page, TONSIL);
    const { fresh, context } = await openShareLinkFresh(page, browser);

    // shared view skips the landing page and opens the viewer directly
    await expect(fresh.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
    await expect(fresh.getByRole('button', { name: 'Load Tissue' })).toHaveCount(0);
    await context.close();
  });

  test('share URL restores a custom gene group', async ({ page, browser }) => {
    await openTissue(page, TONSIL);
    await openTranscripts(page);
    await page.getByRole('button', { name: 'New group' }).click();
    await page.getByLabel('Group name').fill('My markers');
    // Genes are added through the same dropdown as the main Genes field.
    const groupGenes = page.getByRole('combobox', { name: 'Add genes to group' });
    for (const gene of ['GENEA', 'GENEB']) {
      await groupGenes.click();
      await page.getByRole('option', { name: gene, exact: true }).click();
    }
    await page.keyboard.press('Escape');
    await expect(page.getByText('2 genes', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'GENEA' })).toBeVisible();
    await page.getByRole('button', { name: 'Save group' }).click();
    await expect(page.getByRole('button', { name: 'Edit My markers' })).toBeVisible();
    // A group just made opens, offering its genes to turn on.
    await expect(page.getByRole('button', { name: 'Add GENEA' })).toBeVisible();

    // The next new group starts empty, even with the last group's genes turned on.
    await page.getByLabel('Toggle all My markers genes').check();
    await expect(page.getByText('2 genes · ', { exact: false }).first()).toBeVisible();
    await page.getByRole('button', { name: 'New group' }).click();
    await expect(page.getByText(/No genes yet/)).toBeVisible();
    await expect(page.getByRole('group', { name: 'Genes in this group' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Cancel' }).click();

    const { fresh, context } = await openShareLinkFresh(page, browser);
    await expect(fresh.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
    await openTranscripts(fresh);
    await expect(fresh.getByRole('button', { name: 'Edit My markers' })).toBeVisible({
      timeout: 30_000,
    });
    await context.close();
  });

  // The manifest's segmentation is the default, so restoring the tissue's own outlines
  // is the case that needs a value of its own in the link.
  for (const tissue of [TONSIL, SPLEEN]) {
    for (const segmentation of [DEFAULT_SEGMENTATION, ALT_SEGMENTATION]) {
      test(`${tissue}: share URL restores the ${segmentation} choice`, async ({
        page,
        browser,
      }) => {
        await openTissue(page, tissue);
        await chooseSegmentation(page, segmentation);
        await expectCellsSettled(page);
        const { fresh, context } = await openShareLinkFresh(page, browser);

        await expect(fresh.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
        await openCells(fresh);
        await expect(segmentationSelect(fresh)).toHaveText(segmentation);
        await context.close();
      });
    }
  }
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
