import { defineConfig } from 'vitest/config';

// Standalone test config (vitest prefers this over vite.config.ts, so the app's
// react plugin + deck.gl optimizeDeps don't load for the pure-module tests).
//
// Covered today: pure logic (src/utils, the extracted worker processing modules)
// plus repo-level checks under tests/node. Rendering (deck.gl/WebGL) is verified
// by the Playwright e2e suite against the built app, not unit tests.
export default defineConfig({
  test: {
    include: ['src/**/*.{test,spec}.{ts,tsx}', 'tests/node/**/*.test.{ts,js}'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'lcov'],
      // Scope coverage to the pure-logic modules unit tests are responsible
      // for. Components/hooks (deck.gl heavy) are exercised by e2e instead —
      // a repo-wide threshold over them would be noise.
      include: [
        'src/utils/**/*.ts',
        'src/workers/polygonsProcessing.ts',
        'src/workers/transcriptsProcessing.ts',
      ],
      exclude: [
        'src/**/*.{test,spec}.ts',
        // DOM tooltip + zarr click-info side effects — exercised by e2e, not unit tests
        'src/utils/tooltips.ts',
      ],
      thresholds: {
        lines: 75,
        functions: 75,
        statements: 75,
        branches: 70,
      },
    },
  },
});
