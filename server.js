// Express server for deck.gl Docker Application
// Serves Vite build output and provides health check endpoint

import express from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();

// Environment configuration
// Bun automatically loads .env files
const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.SPATIAL_HOST ?? '0.0.0.0';
const CHAT_API_URL = (process.env.CHAT_API_URL ?? '').replace(/\/+$/, '');
const CHAT_TRUST_AUTH_HEADERS = process.env.CHAT_TRUST_AUTH_HEADERS === 'true';
const CHAT_API_TOKEN = process.env.CHAT_API_TOKEN ?? '';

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

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

// Health check endpoint
app.get('/health', (_req, res) => {
  res.status(200).json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    port: PORT,
  });
});

// Runtime discovery keeps deployments that cannot provide the authenticated
// gateway from rendering a dead chat control. No credential or internal origin
// is disclosed; an empty apiBaseUrl means this server's same-origin `/api`.
app.get('/spatial-assistant-config.json', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    schemaVersion: 1,
    enabled: Boolean(CHAT_API_URL),
    apiBaseUrl: '',
  });
});

// Keep model credentials and dataset authorization server-side. CHAT_API_URL is
// an operator-controlled service origin (for example http://chat-api:8000); the
// browser always talks to this same-origin gateway.
app.use('/api', express.json({ limit: '256kb' }), async (req, res) => {
  if (!CHAT_API_URL) {
    res.status(503).json({
      error: 'assistant_unavailable',
      message: 'The assistant service is not configured for this deployment.',
    });
    return;
  }

  const upstreamUrl = `${CHAT_API_URL}${req.originalUrl}`;
  const controller = new AbortController();
  const abort = () => controller.abort();
  const abortIfIncomplete = () => {
    if (!res.writableEnded) abort();
  };
  req.once('aborted', abort);
  res.once('close', abortIfIncomplete);

  try {
    const headers = new Headers({
      accept: req.get('accept') ?? 'application/x-ndjson',
      'content-type': 'application/json',
    });
    const forwardedHeaders = ['x-request-id'];
    // OIDC headers are trustworthy only when a protected load balancer is the
    // sole ingress and overwrites caller-supplied values. Keep that trust
    // boundary explicit; browser cookies are never forwarded to the model API.
    if (CHAT_TRUST_AUTH_HEADERS) {
      forwardedHeaders.push('x-amzn-oidc-data', 'x-amzn-oidc-identity');
    }
    for (const name of forwardedHeaders) {
      const value = req.get(name);
      if (value) headers.set(name, value);
    }
    if (CHAT_API_TOKEN) headers.set('authorization', `Bearer ${CHAT_API_TOKEN}`);

    const upstream = await fetch(upstreamUrl, {
      method: req.method,
      headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : JSON.stringify(req.body),
      signal: controller.signal,
    });

    res.status(upstream.status);
    for (const name of ['content-type', 'cache-control', 'x-request-id']) {
      const value = upstream.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    if (!upstream.body) {
      res.end();
      return;
    }
    // Await the complete transfer so the disconnect listener remains attached
    // and upstream streaming failures are handled by this request boundary.
    await pipeline(Readable.fromWeb(upstream.body), res, { signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted || res.headersSent) return;
    console.error('Assistant upstream request failed', error);
    res.status(502).json({
      error: 'assistant_upstream_failed',
      message: 'The assistant service could not be reached.',
    });
  } finally {
    req.off('aborted', abort);
    res.off('close', abortIfIncomplete);
  }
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
