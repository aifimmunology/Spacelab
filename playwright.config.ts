import { existsSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';

// E2E suite against the built app serving the generated synthetic fixture
// (tests/fixtures/synthetic-data, not committed — `bun run fixture` writes it).
//
// Two ways to provide the app:
// - CI (preferred): build + run the production Docker image, then
//     E2E_BASE_URL=http://localhost:3000 bunx playwright test
// - Local: `bun run fixture` and `bun run build` once, then `bunx playwright test`
//   — the webServer below spawns server.js against dist/ with the fixture mounted.
//
// WebGL runs on SwiftShader (software) so results match headless CI; canvas
// assertions are variance/difference heuristics, never golden images.

const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:3210';
const FIXTURE_DIR = 'tests/fixtures/synthetic-data';

// Without it the local server serves an empty tissue list and every test fails
// far from the cause.
if (!process.env.E2E_BASE_URL && !existsSync(`${FIXTURE_DIR}/tissue-set-manifest.json`)) {
  throw new Error(`${FIXTURE_DIR} is missing. Generate the test data first: bun run fixture`);
}

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  fullyParallel: false, // journeys share one small server; keep runs deterministic
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: [
            // deterministic software WebGL, same as headless CI runners
            '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader',
            '--disable-gpu-sandbox',
          ],
        },
      },
    },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: 'bun server.js',
        url: `${baseURL}/health`,
        reuseExistingServer: !process.env.CI,
        env: {
          PORT: '3210',
          DATA_DIR: FIXTURE_DIR,
        },
      },
});
