import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: './', // Set the base public path to a relative path
  plugins: [react()],
  optimizeDeps: {
    include: ['deck.gl', '@deck.gl/core', '@deck.gl/react', '@luma.gl/core', '@hms-dbmi/viv', 'zarr', '@zarrita/storage', 'zarrita'],
    esbuildOptions: { target: 'esnext' },
  },
  worker: { format: 'es' },
  server: { port: 3000, open: true },
  build: { target: 'esnext', outDir: 'dist', sourcemap: true },
})
