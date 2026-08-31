import { defineConfig, devices } from '@playwright/test';

// E2E suite against the built app serving the committed synthetic fixture
// (tests/fixtures/synthetic-data).
//
// Two ways to provide the app:
// - CI (preferred): build + run the production Docker image, then
//     E2E_BASE_URL=http://localhost:3000 bunx playwright test
// - Local: `bun run build` once, then `bunx playwright test` — the webServer
//   below spawns server.js against dist/ with the fixture mounted.
//
// WebGL runs on SwiftShader (software) so results match headless CI; canvas
// assertions are variance/difference heuristics, never golden images.

const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:3210';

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
          DATA_DIR: 'tests/fixtures/synthetic-data',
        },
      },
});
