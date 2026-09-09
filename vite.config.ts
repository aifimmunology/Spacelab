import { defineConfig, type PluginOption, type ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';
import express from 'express';
import { existsSync } from 'node:fs';

// Serve the mounted data directory from the dev server as a fallback, exactly
// like server.js does in production. Set DATA_DIR to a `*_app_ready` directory:
//   DATA_DIR=/path/to/pipeline_data_app_ready bun run dev
const DATA_DIR = process.env.DATA_DIR;
const CHAT_API_URL = process.env.CHAT_API_URL;

function unavailableChatApi(apiUrl?: string): PluginOption {
  return {
    name: 'unavailable-chat-api',
    apply: 'serve',
    configureServer(server: ViteDevServer) {
      server.middlewares.use('/spatial-assistant-config.json', (_req, res) => {
        res.statusCode = 200;
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ schemaVersion: 1, enabled: Boolean(apiUrl), apiBaseUrl: '' }));
      });
      if (apiUrl) return;
      server.middlewares.use('/api', (_req, res) => {
        res.statusCode = 503;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            error: 'assistant_unavailable',
            message: 'Set CHAT_API_URL to enable the assistant in development.',
          }),
        );
      });
    },
  };
}

function serveDataDir(dir?: string): PluginOption {
  return {
    name: 'serve-data-dir',
    apply: 'serve', // dev server only; production uses server.js
    configureServer(server: ViteDevServer) {
      if (!dir) {
        server.config.logger.warn(
          '[serve-data-dir] DATA_DIR is not set — the app will load with no data. ' +
            'Run with e.g. `DATA_DIR=/path/to/pipeline_data_app_ready bun run dev`.',
        );
        return;
      }
      if (!existsSync(dir)) {
        server.config.logger.warn(`[serve-data-dir] DATA_DIR does not exist: ${dir}`);
      }
      const serve = express.static(dir, {
        dotfiles: 'allow', // zarr uses .zarray/.zattrs/.zgroup
        setHeaders: (res, filePath) => {
          if (/\.(zarray|zattrs|zgroup)$/.test(filePath)) {
            res.setHeader('Content-Type', 'application/json');
          }
        },
      });
      // Register in the hook body so this runs BEFORE Vite's SPA/html fallback
      // (which would otherwise answer data requests with index.html). For any
      // path not present in DATA_DIR, express.static calls next() and the
      // request falls through to Vite (app assets, HMR, /@vite, etc.).
      server.middlewares.use(serve);
    },
  };
}

export default defineConfig({
  base: './', // Set the base public path to a relative path
  plugins: [react(), unavailableChatApi(CHAT_API_URL), serveDataDir(DATA_DIR)],
  optimizeDeps: {
    include: ['@deck.gl/core', '@deck.gl/react', '@hms-dbmi/viv', 'zarr', 'zarrita'],
    esbuildOptions: { target: 'esnext' },
  },
  worker: { format: 'es' },
  server: {
    port: 3000,
    open: true,
    proxy: CHAT_API_URL
      ? {
          '/api': {
            target: CHAT_API_URL,
            changeOrigin: true,
          },
        }
      : undefined,
  },
  build: { target: 'esnext', outDir: 'dist', sourcemap: true },
});
