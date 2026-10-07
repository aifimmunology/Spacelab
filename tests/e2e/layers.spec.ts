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
  GEOJSON_SEGMENTATION,
  openCells,
  openLayer,
  openSettings,
  openTissue,
  pixelStats,
  SPLEEN,
  segmentationSelect,
  TONSIL,
  viewTranscriptsAs,
} from './helpers';

// Every menu permutation of the three data layers (tissue image, cells,
// transcripts), on one tissue of each format the app reads: TONSIL is the allen
// *-spatial-viz.zarr format, SPLEEN a scverse SpatialData store. Both carry a
// GeoJSON alternative segmentation as well as their own outlines.
//
// Each test opens its tissue fresh, so a failure names one permutation and
// never cascades into the next. Every test also fails on page/console errors.

const TISSUES = [
  { name: TONSIL, format: 'allen' },
  { name: SPLEEN, format: 'SpatialData' },
];
const SEGMENTATIONS = [DEFAULT_SEGMENTATION, GEOJSON_SEGMENTATION];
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
          await page.getByRole('button', { name: 'Show all markers' }).click();
          await expectCanvasChange(page, isolated, 'showing all markers');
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
        await page.getByRole('button', { name: 'Show layer' }).click();
        await expectCanvasChange(page, hidden, 'showing the image layer');
      });
    });

    // ---------------------------------------------------------------- cells
    test.describe('cells layer', () => {
      test('lists the tissue outlines and the GeoJSON segmentation', async ({ page }) => {
        await openTissue(page, tissue.name);
        await openCells(page);
        await expect(segmentationSelect(page)).toHaveText(DEFAULT_SEGMENTATION);
        await segmentationSelect(page).click();
        const options = page.getByRole('option');
        await expect(options).toHaveText([DEFAULT_SEGMENTATION, GEOJSON_SEGMENTATION]);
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
          await page.getByRole('button', { name: 'Show layer' }).click();
          await expectCanvasChange(page, hidden, 'showing the cells layer');
        });

        test(`${segmentation}: hiding and showing a cell type`, async ({ page }) => {
          await openTissue(page, tissue.name);
          await showCells(page, segmentation);
          const shown = await canvasShot(page);
          // each legend row is titled "<category> (<count> | <pct>%)"
          await page.locator(`[title^="${CELL_TYPES[0]} ("]`).getByRole('checkbox').uncheck();
          await expectCanvasChange(page, shown, `hiding ${CELL_TYPES[0]}`);
        });
      }

      test('switching segmentations back and forth keeps the cells drawn', async ({ page }) => {
        await openTissue(page, tissue.name);
        await showCells(page, DEFAULT_SEGMENTATION);
        const xenium = await canvasShot(page);
        await chooseSegmentation(page, GEOJSON_SEGMENTATION);
        await expectCellsSettled(page);
        await expectCanvasChange(page, xenium, 'switching to GeoJSON');
        const geojson = await canvasShot(page);
        await chooseSegmentation(page, DEFAULT_SEGMENTATION);
        await expectCellsSettled(page);
        await expectCanvasChange(page, geojson, 'switching back');
        for (const cat of CELL_TYPES)
          await expect(page.getByText(cat, { exact: true })).toBeVisible();
      });

      // View cells as × Resolution, on the tissue's own outlines.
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

      test(`${DEFAULT_SEGMENTATION}: Solid and Outline draw differently`, async ({ page }) => {
        await openTissue(page, tissue.name);
        await showCells(page, DEFAULT_SEGMENTATION);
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

      test(`${GEOJSON_SEGMENTATION}: View cells as and Resolution are disabled`, async ({
        page,
      }) => {
        await openTissue(page, tissue.name);
        await showCells(page, GEOJSON_SEGMENTATION);
        await openSettings(page);
        for (const name of ['Solid', 'Outline', 'Auto', 'Low', 'Medium', 'High']) {
          await expect(toggle(page, name)).toBeDisabled();
        }
        await expect(
          page.getByText(
            'GeoJSON segmentations are always drawn filled, with outlines once zoomed in.',
          ),
        ).toBeVisible();
        // GeoJSON outlines are drawn when zoomed in, so their width stays adjustable
        await expect(page.getByLabel('Outline line width')).toBeVisible();

        // and both come back with the tissue's own outlines
        await closeSettings(page);
        await chooseSegmentation(page, DEFAULT_SEGMENTATION);
        await openSettings(page);
        for (const name of ['Solid', 'Outline', 'Auto', 'Low', 'Medium', 'High']) {
          await expect(toggle(page, name)).toBeEnabled();
        }
      });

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
        await expect(page.getByText(/Total transcripts: [1-9][\d,]*/)).toBeVisible({
          timeout: 30_000,
        });
        await expectCanvasChange(page, before, 'GENEA points');
      });

      test('Heatmap', async ({ page }) => {
        await openTissue(page, tissue.name);
        await addGene(page, 'GENEA');
        await expect(page.getByText(/Total transcripts: [1-9]/)).toBeVisible({ timeout: 30_000 });
        const points = await canvasShot(page);
        await viewTranscriptsAs(page).getByRole('button', { name: 'Heatmap' }).click();
        await expect(page.getByText(/Heatmap view/)).toBeVisible({ timeout: 30_000 });
        await expectCanvasChange(page, points, 'heatmap');
      });

      test('Paired: asks for two genes, then draws the pair', async ({ page }) => {
        await openTissue(page, tissue.name);
        await addGene(page, 'GENEA');
        await viewTranscriptsAs(page).getByRole('button', { name: 'Paired' }).click();
        await expect(page.getByText('Select 2 genes to view paired heatmap.')).toBeVisible();
        const one = await canvasShot(page);
        await addGene(page, 'GENEB');
        // each gene row carries an unlabeled "use in the pair" checkbox
        for (const gene of ['GENEA', 'GENEB']) {
          await page
            .getByRole('paragraph')
            .filter({ hasText: new RegExp(`^${gene} \\(`) })
            .getByRole('checkbox')
            .check();
        }
        await expect(page.getByText('2 genes selected.')).toBeVisible({ timeout: 30_000 });
        await expectCanvasChange(page, one, 'paired heatmap');
      });

      for (const segmentation of SEGMENTATIONS) {
        test(`Counts colors the ${segmentation} by expression`, async ({ page }) => {
          await openTissue(page, tissue.name);
          await chooseSegmentation(page, segmentation);
          await expectCellsSettled(page);
          await addGene(page, 'GENEA');
          const before = await canvasShot(page);
          await viewTranscriptsAs(page).getByRole('button', { name: 'Counts' }).click();
          await expect(page.getByText(/Expression view/)).toBeVisible({ timeout: 30_000 });
          await expectCanvasChange(page, before, `counts on ${segmentation}`);
        });

        test(`Scores colors the ${segmentation} by gene score`, async ({ page }) => {
          await openTissue(page, tissue.name);
          await chooseSegmentation(page, segmentation);
          await expectCellsSettled(page);
          await addGene(page, 'GENEA');
          await addGene(page, 'GENEB');
          const before = await canvasShot(page);
          await viewTranscriptsAs(page).getByRole('button', { name: 'Scores' }).click();
          await page.getByRole('button', { name: 'Calculate gene scores' }).click();
          await expectCanvasChange(page, before, `scores on ${segmentation}`);
        });
      }

      test('hiding and showing the transcripts layer', async ({ page }) => {
        await openTissue(page, tissue.name);
        await addGene(page, 'GENEA');
        await expect(page.getByText(/Total transcripts: [1-9]/)).toBeVisible({ timeout: 30_000 });
        const shown = await canvasShot(page);
        await page.getByRole('button', { name: 'Hide layer' }).click();
        await expectCanvasChange(page, shown, 'hiding transcripts');
        const hidden = await canvasShot(page);
        await page.getByRole('button', { name: 'Show layer' }).click();
        await expectCanvasChange(page, hidden, 'showing transcripts');
      });
    });
  });
}
