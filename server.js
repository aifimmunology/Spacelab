// Express server for deck.gl Docker Application
// Serves Vite build output and provides health check endpoint

import express from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();

// Environment configuration
// Bun automatically loads .env files
const PORT = Number(process.env.PORT ?? 3000);
const HOST = '0.0.0.0';

// Fail fast with a clear message instead of letting express.static(undefined)
// throw a cryptic TypeError at startup.
if (!process.env.DATA_DIR) {
  console.error(
    'DATA_DIR is not set. Point it at a *_app_ready data directory, e.g. ' +
      'DATA_DIR=/spatial_data_dir bun run server.js',
  );
  process.exit(1);
}

// Log configuration on startup
console.log('=== Server Configuration ===');
console.log(`Host: ${HOST}`);
console.log(`Port: ${PORT}`);

app.set('etag', false);

// Health check endpoint
app.get('/health', (_req, res) => {
  res.status(200).json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    port: PORT,
  });
});

// CORS middleware
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.header(
    'Access-Control-Allow-Headers',
    'Origin, X-Requested-With, Content-Type, Accept, Range',
  );
  res.header('Access-Control-Expose-Headers', 'Content-Length, Content-Range');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// API routes can be added here
// app.use('/api', apiRouter);

// Serve static files from Vite build output (dist) in prod/stage
const distPath = join(__dirname, 'dist');
app.use(express.static(distPath));

// Serve static files from mounted data directory
app.use(
  express.static(process.env.DATA_DIR, {
    dotfiles: 'allow',
    setHeaders: (res, filePath) => {
      if (
        filePath.endsWith('.zarray') ||
        filePath.endsWith('.zattrs') ||
        filePath.endsWith('.zgroup')
      ) {
        res.setHeader('Content-Type', 'application/json');
      }
    },
  }),
);

// Fallback to index.html for client-side routing
app.get('/', (_req, res) => {
  res.sendFile(join(distPath, 'index.html'));
});

// Start server
app.listen(PORT, HOST, () => {
  console.log(`deck.gl Express server running on http://${HOST}:${PORT}`);
  console.log(`Health check available at http://${HOST}:${PORT}/health`);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('SIGTERM signal received: closing HTTP server');
  process.exit(0);
});

process.on('SIGINT', () => {
  console.log('SIGINT signal received: closing HTTP server');
  process.exit(0);
});
