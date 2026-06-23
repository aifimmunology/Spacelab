import { defineConfig } from 'vitest/config';

// Standalone test config (vitest prefers this over vite.config.ts, so the app's
// react plugin + deck.gl optimizeDeps don't load for the pure-module tests).
// The only covered module today is utils/shareState.ts; it imports nothing from
// the framework, so the default node environment is sufficient.
export default defineConfig({
  test: {
    include: ['home/workspace/src/**/*.{test,spec}.ts'],
    environment: 'node',
  },
});
