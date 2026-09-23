import { defineConfig, type PluginOption, type ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';
import express from 'express';
import { existsSync } from 'node:fs';

// Serve the mounted data directory from the dev server as a fallback, exactly
// like server.js does in production. Set DATA_DIR to a `*_app_ready` directory:
//   DATA_DIR=/path/to/pipeline_data_app_ready bun run dev
const DATA_DIR = process.env.DATA_DIR;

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
      // ...except inside a zarr store, where a miss has to be a real 404.
      // zarrita probes for the v3 zarr.json before falling back to the v2
      // .zarray the pipeline writes; if Vite answers that probe with
      // index.html at status 200, zarrita JSON.parses HTML and the load dies
      // with "Unexpected token '<'" instead of falling back. Nothing but data
      // lives under a *.zarr/ path, so scoping to that leaves app assets alone.
      server.middlewares.use((req, res, next) => {
        if (req.url?.includes('.zarr/')) {
          res.statusCode = 404;
          res.end();
          return;
        }
        next();
      });
    },
  };
}

export default defineConfig({
  base: './', // Set the base public path to a relative path
  plugins: [react(), serveDataDir(DATA_DIR)],
  optimizeDeps: {
    include: ['@deck.gl/core', '@deck.gl/react', '@hms-dbmi/viv', 'zarr', 'zarrita'],
    esbuildOptions: { target: 'esnext' },
  },
  worker: { format: 'es' },
  server: { port: 3000, open: true },
  build: { target: 'esnext', outDir: 'dist', sourcemap: true },
});
