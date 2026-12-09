import { expect, type Page, test } from '@playwright/test';
import {
  addGene,
  CELL_TYPES,
  canvasShot,
  chooseAnnotation,
  chooseSegmentation,
  closeSettings,
  collectErrors,
  DEFAULT_SEGMENTATION,
  expectCanvasChange,
  expectCellsSettled,
  ALT_SEGMENTATION,
  openCells,
  openLayer,
  openSettings,
  openTissue,
  pixelStats,
  SPLEEN,
  segmentationSelect,
  TONSIL,
  viewTranscriptsAs,
  totalTranscripts,
  geneRowName,
  highlightedGene,
  pairCheckbox,
} from './helpers';

// Every menu permutation of the three data layers (tissue image, cells,
// transcripts), on one tissue of each format the app reads: TONSIL is the allen
// *-spatial-viz.zarr format, SPLEEN a scverse SpatialData store. Both carry a
// flat alternative segmentation as well as their own outlines.
//
// Each test opens its tissue fresh, so a failure names one permutation and
// never cascades into the next. Every test also fails on page/console errors.

const TISSUES = [
  { name: TONSIL, format: 'allen' },
  { name: SPLEEN, format: 'SpatialData' },
];
const SEGMENTATIONS = [DEFAULT_SEGMENTATION, ALT_SEGMENTATION];
const MARKERS = ['DAPI', 'CD45'];

let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = collectErrors(page);
});
test.afterEach(() => {
  expect(errors, 'page or console errors').toEqual([]);
});

// The cells legend for each annotation choice.
async function expectLegend(page: Page, annotation: string): Promise<void> {
  if (annotation === 'cell_type') {
    for (const cat of CELL_TYPES) await expect(page.getByText(cat, { exact: true })).toBeVisible();
  } else {
    // a continuous legend: the column name over its value range, no categories
    await expect(page.getByRole('paragraph').filter({ hasText: /^score$/ })).toBeVisible();
    await expect(page.getByText('T cell', { exact: true })).toHaveCount(0);
  }
}

// Draws the cells with an annotation on the given segmentation.
async function showCells(page: Page, segmentation: string, annotation = 'cell_type') {
  await chooseSegmentation(page, segmentation);
  await chooseAnnotation(page, annotation);
  await expectCellsSettled(page);
}

const toggle = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

for (const tissue of TISSUES) {
  test.describe(`${tissue.name} (${tissue.format})`, () => {
    // ---------------------------------------------------------------- image
    test.describe('tissue image layer', () => {
      for (const marker of MARKERS) {
        test(`hiding and showing ${marker} changes the image`, async ({ page }) => {
          await openTissue(page, tissue.name);
          await openLayer(page, 'Tissue image layer', page.getByText(marker, { exact: true }));
          const row = page.locator('li, .MuiBox-root').filter({ hasText: marker }).last();
          const visibility = row.getByRole('checkbox');
          const before = await canvasShot(page);

          await visibility.uncheck();
          await expectCanvasChange(page, before, `hiding ${marker}`);
          const hidden = await canvasShot(page);
          await visibility.check();
          await expectCanvasChange(page, hidden, `showing ${marker}`);
        });

        test(`isolating ${marker} and showing all again`, async ({ page }) => {
          await openTissue(page, tissue.name);
          await openLayer(page, 'Tissue image layer', page.getByText(marker, { exact: true }));
          const before = await canvasShot(page);

          await page.getByRole('button', { name: `Isolate ${marker}` }).click();
          await expectCanvasChange(page, before, `isolating ${marker}`);
          const isolated = await canvasShot(page);
          await page.getByRole('button', { name: 'Show all channels' }).click();
          await expectCanvasChange(page, isolated, 'showing all channels');
        });

        test(`removing ${marker} and adding it back`, async ({ page }) => {
          await openTissue(page, tissue.name);
          await openLayer(page, 'Tissue image layer', page.getByText(marker, { exact: true }));
          const before = await canvasShot(page);

          await page.getByRole('button', { name: `Remove ${marker}` }).click();
          await expect(page.getByRole('button', { name: `Remove ${marker}` })).toHaveCount(0);
          await expectCanvasChange(page, before, `removing ${marker}`);

          await page.getByRole('combobox').first().click();
          await page.getByRole('option', { name: marker, exact: true }).click();
          await expect(page.getByRole('button', { name: `Remove ${marker}` })).toBeVisible();
        });
      }

      test('hiding and showing the image layer', async ({ page }) => {
        await openTissue(page, tissue.name);
        await openLayer(page, 'Tissue image layer', page.getByText(MARKERS[0], { exact: true }));
        const before = await canvasShot(page);
        await page.getByRole('button', { name: 'Hide layer' }).click();
        await expectCanvasChange(page, before, 'hiding the image layer');
        const hidden = await canvasShot(page);
        await page.getByRole('button', { name: 'Show layer' }).last().click();
        await expectCanvasChange(page, hidden, 'showing the image layer');
      });
    });

    // ---------------------------------------------------------------- cells
    test.describe('cells layer', () => {
      test('opens on the manifest segmentation, with the tissue outlines listed last', async ({
        page,
      }) => {
        await openTissue(page, tissue.name);
        await openCells(page);
        await expect(segmentationSelect(page)).toHaveText(ALT_SEGMENTATION);
        await segmentationSelect(page).click();
        const options = page.getByRole('option');
        await expect(options).toHaveText([ALT_SEGMENTATION, DEFAULT_SEGMENTATION]);
        await page.keyboard.press('Escape');
      });

      for (const segmentation of SEGMENTATIONS) {
        for (const annotation of ['cell_type', 'score']) {
          test(`${segmentation} × ${annotation}`, async ({ page }) => {
            await openTissue(page, tissue.name);
            const before = await canvasShot(page);
            await showCells(page, segmentation, annotation);
            await expectLegend(page, annotation);
            // polygon and table counts match in the fixture: annotations color it
            await expect(page.getByRole('alert')).toHaveCount(0);
            await expectCanvasChange(page, before, `${segmentation} colored by ${annotation}`);
          });
        }

        test(`${segmentation}: clearing the annotation`, async ({ page }) => {
          await openTissue(page, tissue.name);
          await showCells(page, segmentation);
          const colored = await canvasShot(page);
          const field = page
            .locator('.MuiFormControl-root')
            .filter({ hasText: 'Cell annotations' });
          await field.hover();
          await field.getByRole('button', { name: 'Clear' }).click();
          await expect(page.getByText('Select cell annotations to begin')).toBeVisible();
          await expectCanvasChange(page, colored, 'annotation cleared');
        });

        test(`${segmentation}: hiding and showing the cells layer`, async ({ page }) => {
          await openTissue(page, tissue.name);
          await showCells(page, segmentation);
          const shown = await canvasShot(page);
          await page.getByRole('button', { name: 'Hide layer' }).click();
          await expectCanvasChange(page, shown, 'hiding the cells layer');
          const hidden = await canvasShot(page);
          await page.getByRole('button', { name: 'Show layer' }).last().click();
          await expectCanvasChange(page, hidden, 'showing the cells layer');
        });

        test(`${segmentation}: hiding and showing a cell type`, async ({ page }) => {
          await openTissue(page, tissue.name);
          await showCells(page, segmentation);
          const shown = await canvasShot(page);
          await page.locator(`[data-celltype="${CELL_TYPES[0]}"]`).getByRole('checkbox').uncheck();
          await expectCanvasChange(page, shown, `hiding ${CELL_TYPES[0]}`);
        });
      }

      test('switching segmentations back and forth keeps the cells drawn', async ({ page }) => {
        await openTissue(page, tissue.name);
        await showCells(page, DEFAULT_SEGMENTATION);
        const xenium = await canvasShot(page);
        await chooseSegmentation(page, ALT_SEGMENTATION);
        await expectCellsSettled(page);
        await expectCanvasChange(page, xenium, 'switching to the alternative');
        const alt = await canvasShot(page);
        await chooseSegmentation(page, DEFAULT_SEGMENTATION);
        await expectCellsSettled(page);
        await expectCanvasChange(page, alt, 'switching back');
        for (const cat of CELL_TYPES)
          await expect(page.getByText(cat, { exact: true })).toBeVisible();
      });

      // View as (Solid / Outline) × Resolution, on the tissue's own outlines.
      for (const viewAs of ['Solid', 'Outline']) {
        for (const resolution of ['Auto', 'Low', 'Medium', 'High']) {
          test(`${DEFAULT_SEGMENTATION}: ${viewAs} × ${resolution} resolution`, async ({
            page,
          }) => {
            await openTissue(page, tissue.name);
            await showCells(page, DEFAULT_SEGMENTATION);
            await openSettings(page);
            await toggle(page, viewAs).click();
            await toggle(page, resolution).click();
            await expect(toggle(page, viewAs)).toHaveAttribute('aria-pressed', 'true');
            await expect(toggle(page, resolution)).toHaveAttribute('aria-pressed', 'true');
            await expect(page.getByLabel('Outline line width')).toHaveCount(
              viewAs === 'Outline' ? 1 : 0,
            );
            await closeSettings(page);
            await expectCellsSettled(page);
            expect(pixelStats(await canvasShot(page)).stddev).toBeGreaterThan(5);
          });
        }
      }

      // Points are cell centers: no Resolution, a Point size slider instead.
      test(`${DEFAULT_SEGMENTATION}: Points`, async ({ page }) => {
        await openTissue(page, tissue.name);
        await showCells(page, DEFAULT_SEGMENTATION);
        await openSettings(page);
        await toggle(page, 'Points').click();
        await expect(toggle(page, 'Points')).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByLabel('Cell point size')).toHaveCount(1);
        await expect(page.getByLabel('Outline line width')).toHaveCount(0);
        await expect(toggle(page, 'Auto')).toHaveCount(0);
        await closeSettings(page);
        await expectCellsSettled(page);
        expect(pixelStats(await canvasShot(page)).stddev).toBeGreaterThan(5);
      });

      for (const segmentation of SEGMENTATIONS) {
        test(`${segmentation}: Solid and Outline draw differently`, async ({ page }) => {
          await openTissue(page, tissue.name);
          await showCells(page, segmentation);
          await openSettings(page);
          await toggle(page, 'High').click(); // outlines are drawn as fills at low detail
          await toggle(page, 'Solid').click();
          await closeSettings(page);
          await expectCellsSettled(page);
          const solid = await canvasShot(page);
          await openSettings(page);
          await toggle(page, 'Outline').click();
          await closeSettings(page);
          await expectCanvasChange(page, solid, 'Outline after Solid');
        });
      }

      test('opacity changes the cells', async ({ page }) => {
        await openTissue(page, tissue.name);
        await showCells(page, DEFAULT_SEGMENTATION);
        const before = await canvasShot(page);
        await openSettings(page);
        const slider = page.getByLabel('Polygon opacity');
        await slider.focus();
        await page.keyboard.press('Home'); // opacity 0
        await closeSettings(page);
        await expectCanvasChange(page, before, 'opacity 0');
      });
    });

    // ---------------------------------------------------------- transcripts
    test.describe('transcripts layer', () => {
      test('Points: selecting a gene draws its transcripts', async ({ page }) => {
        await openTissue(page, tissue.name);
        const before = await canvasShot(page);
        await addGene(page, 'GENEA');
        await expect(totalTranscripts(page)).toBeVisible({
          timeout: 30_000,
        });
        await expectCanvasChange(page, before, 'GENEA points');
      });

      test('Points: clicking a gene shows only that gene, again shows all', async ({ page }) => {
        await openTissue(page, tissue.name);
        await addGene(page, 'GENEA');
        await addGene(page, 'GENEB');
        await expect(totalTranscripts(page)).toBeVisible({ timeout: 30_000 });
        const both = await canvasShot(page);
        await geneRowName(page, 'GENEA').click();
        await expect(highlightedGene(page)).toBeVisible({ timeout: 30_000 });
        await expectCanvasChange(page, both, 'GENEA alone');
        await geneRowName(page, 'GENEA').click();
        await expect(highlightedGene(page)).toBeHidden();
      });

      test('Paired: asks for two genes, then draws the pair', async ({ page }) => {
        await openTissue(page, tissue.name);
        await addGene(page, 'GENEA');
        await viewTranscriptsAs(page).getByRole('button', { name: 'Paired heatmap' }).click();
        await expect(page.getByText('Select 2 genes to blend in the paired view.')).toBeVisible();
        const one = await canvasShot(page);
        await addGene(page, 'GENEB');
        for (const gene of ['GENEA', 'GENEB']) await pairCheckbox(page, gene).check();
        await expect(page.getByText('2 genes selected.')).toBeVisible({ timeout: 30_000 });
        await expectCanvasChange(page, one, 'paired view');
      });

      for (const segmentation of SEGMENTATIONS) {
        test(`Counts colors the ${segmentation} by expression`, async ({ page }) => {
          await openTissue(page, tissue.name);
          await chooseSegmentation(page, segmentation);
          await expectCellsSettled(page);
          await addGene(page, 'GENEA');
          const before = await canvasShot(page);
          await viewTranscriptsAs(page).getByRole('button', { name: 'Expression' }).click();
          await expect(page.getByText('Colors the cell polygons')).toBeVisible({ timeout: 30_000 });
          await expectCanvasChange(page, before, `counts on ${segmentation}`);
        });

        test(`Scores colors the ${segmentation} by gene score`, async ({ page }) => {
          await openTissue(page, tissue.name);
          await chooseSegmentation(page, segmentation);
          await expectCellsSettled(page);
          await addGene(page, 'GENEA');
          await addGene(page, 'GENEB');
          const before = await canvasShot(page);
          await viewTranscriptsAs(page).getByRole('button', { name: 'Gene scores' }).click();
          await page.getByRole('button', { name: 'Calculate gene scores' }).click();
          await expectCanvasChange(page, before, `scores on ${segmentation}`);
        });
      }

      test('hiding and showing the transcripts layer', async ({ page }) => {
        await openTissue(page, tissue.name);
        await addGene(page, 'GENEA');
        await expect(totalTranscripts(page)).toBeVisible({ timeout: 30_000 });
        const shown = await canvasShot(page);
        await page.getByRole('button', { name: 'Hide layer' }).click();
        await expectCanvasChange(page, shown, 'hiding transcripts');
        const hidden = await canvasShot(page);
        await page.getByRole('button', { name: 'Show layer' }).last().click();
        await expectCanvasChange(page, hidden, 'showing transcripts');
      });
    });
  });
}
