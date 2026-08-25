import { defineConfig } from 'vitest/config';

// Standalone test config (vitest prefers this over vite.config.ts, so the app's
// react plugin + deck.gl optimizeDeps don't load for the pure-module tests).
export default defineConfig({
  test: {
    include: ['src/**/*.{test,spec}.{ts,tsx}', 'tests/node/**/*.test.{ts,js}'],
    environment: 'node',
  },
});
