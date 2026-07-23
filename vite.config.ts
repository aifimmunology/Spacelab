import { defineConfig, type PluginOption, type ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'
import express from 'express'
import { existsSync } from 'fs'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'

const configDir = dirname(fileURLToPath(import.meta.url))

// The app source lives in `home/workspace/`. For local dev we run Vite from the
// repo root, so point `root` there. In the Docker build this config is copied
// next to index.html, so fall back to the config's own directory.
const appRoot = existsSync(join(configDir, 'home/workspace/index.html'))
  ? join(configDir, 'home/workspace')
  : configDir

// Serve the mounted data directory from the dev server as a fallback, exactly
// like server.js does in production. Set DATA_DIR to a `*_app_ready` directory:
//   DATA_DIR=/path/to/pipeline_data_app_ready bun run dev
const DATA_DIR = process.env.DATA_DIR

function serveDataDir(dir?: string): PluginOption {
  return {
    name: 'serve-data-dir',
    apply: 'serve', // dev server only; production uses server.js
    configureServer(server: ViteDevServer) {
      if (!dir) {
        server.config.logger.warn(
          '[serve-data-dir] DATA_DIR is not set — the app will load with no data. ' +
            'Run with e.g. `DATA_DIR=/path/to/pipeline_data_app_ready bun run dev`.',
        )
        return
      }
      if (!existsSync(dir)) {
        server.config.logger.warn(`[serve-data-dir] DATA_DIR does not exist: ${dir}`)
      }
      const serve = express.static(dir, {
        dotfiles: 'allow', // zarr uses .zarray/.zattrs/.zgroup
        setHeaders: (res, filePath) => {
          if (/\.(zarray|zattrs|zgroup)$/.test(filePath)) {
            res.setHeader('Content-Type', 'application/json')
          }
        },
      })
      // Register in the hook body so this runs BEFORE Vite's SPA/html fallback
      // (which would otherwise answer data requests with index.html). For any
      // path not present in DATA_DIR, express.static calls next() and the
      // request falls through to Vite (app assets, HMR, /@vite, etc.).
      server.middlewares.use(serve)
    },
  }
}

export default defineConfig({
  root: appRoot,
  base: './', // Set the base public path to a relative path
  plugins: [react(), serveDataDir(DATA_DIR)],
  optimizeDeps: {
    include: ['deck.gl', '@deck.gl/core', '@deck.gl/react', '@luma.gl/core', '@hms-dbmi/viv', 'zarr', '@zarrita/storage', 'zarrita'],
    esbuildOptions: { target: 'esnext' },
  },
  worker: { format: 'es' },
  server: { port: 3000, open: true },
  build: { target: 'esnext', outDir: 'dist', sourcemap: true },
})
