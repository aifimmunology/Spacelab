import { expect, type Page, test } from '@playwright/test';

const DATASET_NAME = 'Synthetic Tonsil';

test('live ChatNOVA filters the gallery only after confirmation and supports undo', async ({
  page,
}) => {
  test.skip(process.env.CHATNOVA_LIVE_E2E !== '1', 'Requires an explorer connected to ChatNOVA.');
  await page.goto('/');
  const tonsil = page.getByText(DATASET_NAME, { exact: true });
  const spleen = page.getByText('Synthetic Spleen', { exact: true });
  await expect(tonsil).toBeVisible();
  await expect(spleen).toBeVisible();
  await page.getByRole('button', { name: 'Ask the spatial assistant' }).click();

  for (const [button, outcome] of [
    ['Dismiss', 'rejected'],
    ['Apply', 'applied'],
  ]) {
    await page.getByLabel('Ask about this spatial dataset').fill('Filter to Mouse datasets.');
    await page.getByRole('button', { name: 'Send' }).click();
    const confirm = page.getByRole('button', { name: button, exact: true });
    await expect(confirm).toBeVisible();
    await expect(tonsil).toBeVisible();
    const [receipt] = await Promise.all([
      page.waitForResponse((response) => response.url().endsWith('/action-result')),
      confirm.click(),
    ]);
    expect(receipt.request().postDataJSON()).toMatchObject({ status: outcome });
    expect(receipt.status()).toBe(202);
    expect(await receipt.json()).toMatchObject({ accepted: true });
    if (outcome === 'rejected') await expect(tonsil).toBeVisible();
  }

  await expect(tonsil).toHaveCount(0);
  await expect(spleen).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(tonsil).toBeVisible();
  await expect(spleen).toBeVisible();
});

async function openTissue(page: Page): Promise<void> {
  await page.goto('/');
  const card = page
    .locator('.MuiCard-root')
    .filter({ has: page.getByText(DATASET_NAME, { exact: true }) });
  await card.getByRole('button', { name: 'Load Tissue' }).click();
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/μm|mm/).first()).toBeVisible({ timeout: 30_000 });
}

test('streams grounded chat and applies then undoes a confirmed viewer action', async ({
  page,
}) => {
  let capturedContext: Record<string, unknown> | undefined;
  const actionResults: Record<string, unknown>[] = [];

  await page.route('**/spatial-assistant-config.json', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ schemaVersion: 1, enabled: true, apiBaseUrl: '' }),
    }),
  );

  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/action-result')) {
      actionResults.push(request.postDataJSON() as Record<string, unknown>);
      await route.fulfill({
        status: 202,
        contentType: 'application/json',
        body: '{"accepted":true}',
      });
      return;
    }
    if (path !== '/api/chat') {
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
      return;
    }

    const body = request.postDataJSON() as {
      message_id: string;
      context: { revision: number; dataset: { uuid: string }; viewer: Record<string, unknown> };
    };
    capturedContext = body.context as unknown as Record<string, unknown>;
    const envelope = {
      schema_version: '1.0',
      timestamp: '2026-09-08T12:00:00Z',
      conversation_id: 'conversation-e2e',
      message_id: body.message_id,
      request_id: 'request-e2e',
    };
    const content = 'GENEA is in this dataset panel. I prepared a transcript-layer change.';
    const events = [
      { ...envelope, type: 'run.started', sequence: 0 },
      { ...envelope, type: 'assistant.delta', sequence: 1, delta: content },
      {
        ...envelope,
        type: 'viewer.action.proposed',
        sequence: 2,
        action: {
          action_id: 'action-e2e',
          dataset_uuid: body.context.dataset.uuid,
          base_revision: body.context.revision,
          reason: 'Show the explicitly requested panel gene.',
          requires_confirmation: true,
          type: 'transcripts.configure',
          payload: { genes: ['GENEA'], viewType: 'points' },
        },
      },
      { ...envelope, type: 'assistant.completed', sequence: 3, content, finish_reason: 'stop' },
    ];
    await route.fulfill({
      status: 200,
      contentType: 'application/x-ndjson',
      body: `${events.map((event) => JSON.stringify(event)).join('\n')}\n`,
    });
  });

  await openTissue(page);
  await page.getByRole('button', { name: 'Ask the spatial assistant' }).click();
  await expect(page.getByRole('heading', { name: 'Spatial assistant' })).toBeVisible();
  await expect(page.getByText(DATASET_NAME, { exact: true }).last()).toBeVisible();
  await expect(page.getByText('20 genes', { exact: true })).toBeVisible();

  await page.getByLabel('Ask about this spatial dataset').fill('Show GENEA transcripts');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText(/GENEA is in this dataset panel/)).toBeVisible();
  await expect(page.getByText('Configure transcripts', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Apply' })).toBeVisible();

  expect(capturedContext).toMatchObject({
    dataset: { uuid: 'synthetic-tissue-01', expression_transform: 'raw_counts' },
    viewer: { image: { channelsTruncated: false } },
  });

  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('Applied to the viewer.', { exact: true })).toBeVisible();
  await expect
    .poll(() => actionResults)
    .toContainEqual({
      action_id: 'action-e2e',
      status: 'applied',
      new_revision: expect.any(Number),
    });

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByText('Viewer change undone.', { exact: true })).toBeVisible();
});

test('entering expression counts clears cell labels without advertising a partial undo', async ({
  page,
}) => {
  await page.route('**/spatial-assistant-config.json', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ schemaVersion: 1, enabled: true, apiBaseUrl: '' }),
    }),
  );
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/action-result')) {
      await route.fulfill({
        status: 202,
        contentType: 'application/json',
        body: '{"accepted":true}',
      });
      return;
    }
    if (path !== '/api/chat') {
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
      return;
    }

    const body = request.postDataJSON() as {
      message_id: string;
      context: { revision: number; dataset: { uuid: string } };
    };
    const envelope = {
      schema_version: '1.0',
      timestamp: '2026-09-08T12:00:00Z',
      conversation_id: 'conversation-counts',
      message_id: body.message_id,
      request_id: 'request-counts',
    };
    const content = 'I prepared the requested per-cell GENEA count overlay.';
    const events = [
      { ...envelope, type: 'run.started', sequence: 0 },
      { ...envelope, type: 'assistant.delta', sequence: 1, delta: content },
      {
        ...envelope,
        type: 'viewer.action.proposed',
        sequence: 2,
        action: {
          action_id: 'action-counts',
          dataset_uuid: body.context.dataset.uuid,
          base_revision: body.context.revision,
          reason: 'Display the requested gene as a per-cell expression overlay.',
          requires_confirmation: true,
          type: 'transcripts.configure',
          payload: { genes: ['GENEA'], focusedGene: 'GENEA', viewType: 'counts' },
        },
      },
      { ...envelope, type: 'assistant.completed', sequence: 3, content, finish_reason: 'stop' },
    ];
    await route.fulfill({
      status: 200,
      contentType: 'application/x-ndjson',
      body: `${events.map((event) => JSON.stringify(event)).join('\n')}\n`,
    });
  });

  await openTissue(page);
  await page.getByRole('button', { name: 'Cells layer' }).click();
  const annotationSelect = page.getByRole('combobox').first();
  await annotationSelect.click();
  await page.getByRole('option', { name: 'cell_type' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Total cell polygons: 300')).toBeVisible({ timeout: 30_000 });

  await page.getByRole('button', { name: 'Ask the spatial assistant' }).click();
  await page.getByLabel('Ask about this spatial dataset').fill('Show GENEA counts per cell');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Configure transcripts', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Apply' }).click();

  await expect(page.getByText('Applied to the viewer.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo' })).toHaveCount(0);
  await expect(page.getByText('Select cell annotations to begin', { exact: true })).toBeVisible();
});
