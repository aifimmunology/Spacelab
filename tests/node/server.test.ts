import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Integration tests for server.js (the production Express server). A real
// server process is spawned against a temp DATA_DIR shaped like a minimal
// *_app_ready directory, plus a stub dist/ so static serving is exercised.

const root = join(__dirname, '..', '..');
const runtime = process.env.SERVER_TEST_RUNTIME ?? 'bun';

let dataDir: string;
let serverDir: string;
let proc: ChildProcess | undefined;
let baseUrl: string;

async function waitForHealthy(url: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) return;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`server did not become healthy at ${url}: ${lastErr}`);
}

function spawnServer(env: Record<string, string>): ChildProcess {
  return spawn(runtime, [join(serverDir, 'server.js')], {
    cwd: serverDir,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

beforeAll(async () => {
  // Minimal DATA_DIR: manifest + zarr-style dotfiles + a binary chunk
  dataDir = mkdtempSync(join(tmpdir(), 'spatial-server-data-'));
  writeFileSync(
    join(dataDir, 'tissue-set-manifest.json'),
    JSON.stringify({ majorLabel: 'Test set', tissues: [] }),
  );
  const zarrDir = join(dataDir, 'demo-spatial-viz.zarr');
  mkdirSync(zarrDir);
  writeFileSync(join(zarrDir, '.zattrs'), JSON.stringify({ major_version: 5 }));
  writeFileSync(join(zarrDir, '.zgroup'), JSON.stringify({ zarr_format: 2 }));
  writeFileSync(join(zarrDir, '0'), Buffer.from([1, 2, 3, 4]));

  // Server dir with a stub dist/ — server.js serves dist relative to itself
  serverDir = mkdtempSync(join(tmpdir(), 'spatial-server-app-'));
  const { copyFileSync } = await import('node:fs');
  copyFileSync(join(root, 'server.js'), join(serverDir, 'server.js'));
  writeFileSync(join(serverDir, 'package.json'), JSON.stringify({ type: 'module' }));
  mkdirSync(join(serverDir, 'node_modules'));
  const { symlinkSync } = await import('node:fs');
  symlinkSync(join(root, 'node_modules', 'express'), join(serverDir, 'node_modules', 'express'));
  mkdirSync(join(serverDir, 'dist'));
  writeFileSync(join(serverDir, 'dist', 'index.html'), '<!doctype html><title>stub</title>ok');
  writeFileSync(join(serverDir, 'dist', 'app.js'), 'console.log("stub")');

  const port = 3100 + Math.floor(Math.random() * 400);
  baseUrl = `http://127.0.0.1:${port}`;
  proc = spawnServer({ DATA_DIR: dataDir, PORT: String(port) });
  await waitForHealthy(baseUrl);
}, 30_000);

afterAll(() => {
  proc?.kill();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(serverDir, { recursive: true, force: true });
});

describe('server.js', () => {
  it('serves /health with status healthy', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe('healthy');
  });

  it('serves the SPA index at /', async () => {
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(await res.text()).toContain('stub');
  });

  it('serves built assets from dist/', async () => {
    const res = await fetch(`${baseUrl}/app.js`);
    expect(res.status).toBe(200);
  });

  it('serves data files from DATA_DIR', async () => {
    const res = await fetch(`${baseUrl}/tissue-set-manifest.json`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.majorLabel).toBe('Test set');
  });

  it('serves zarr dotfiles with application/json content type', async () => {
    for (const dotfile of ['.zattrs', '.zgroup']) {
      const res = await fetch(`${baseUrl}/demo-spatial-viz.zarr/${dotfile}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('application/json');
    }
  });

  it('serves binary zarr chunks', async () => {
    const res = await fetch(`${baseUrl}/demo-spatial-viz.zarr/0`);
    expect(res.status).toBe(200);
    const buf = new Uint8Array(await res.arrayBuffer());
    expect(Array.from(buf)).toEqual([1, 2, 3, 4]);
  });

  it('sends permissive CORS headers for cross-origin data reads', async () => {
    // Note: /health is registered before the CORS middleware, so only routes
    // after it (static dist + DATA_DIR) carry the header.
    const res = await fetch(`${baseUrl}/tissue-set-manifest.json`);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('access-control-expose-headers')).toContain('Content-Range');
  });

  it('answers OPTIONS preflight with 204', async () => {
    const res = await fetch(`${baseUrl}/tissue-set-manifest.json`, { method: 'OPTIONS' });
    expect(res.status).toBe(204);
  });

  it('returns a bounded service-unavailable response when chat is not configured', async () => {
    const config = await fetch(`${baseUrl}/spatial-assistant-config.json`);
    expect(config.headers.get('cache-control')).toContain('no-store');
    expect(await config.json()).toEqual({ schemaVersion: 1, enabled: false, apiBaseUrl: '' });

    const res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'What am I looking at?' }),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: 'assistant_unavailable',
      message: 'The assistant service is not configured for this deployment.',
    });
  });

  it('streams the same-origin chat gateway response from its configured service', async () => {
    let receivedBody = '';
    let receivedIdentity: string | undefined;
    let receivedCookie: string | undefined;
    const upstream = createServer((req, res) => {
      receivedIdentity = req.headers['x-amzn-oidc-identity'] as string | undefined;
      receivedCookie = req.headers.cookie;
      req.setEncoding('utf8');
      req.on('data', (chunk) => {
        receivedBody += chunk;
      });
      req.on('end', () => {
        expect(req.url).toBe('/api/chat');
        expect(req.headers.authorization).toBe('Bearer service-token');
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        res.write('{"type":"run.started","request_id":"req-1"}\n');
        res.end('{"type":"assistant.completed","request_id":"req-1"}\n');
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const upstreamPort = (upstream.address() as AddressInfo).port;

    const proxyPort = 3500 + Math.floor(Math.random() * 300);
    const proxyBase = `http://127.0.0.1:${proxyPort}`;
    const proxy = spawnServer({
      DATA_DIR: dataDir,
      PORT: String(proxyPort),
      CHAT_API_URL: `http://127.0.0.1:${upstreamPort}`,
      CHAT_API_TOKEN: 'service-token',
    });

    try {
      await waitForHealthy(proxyBase);
      await expect(
        fetch(`${proxyBase}/spatial-assistant-config.json`).then((response) => response.json()),
      ).resolves.toEqual({ schemaVersion: 1, enabled: true, apiBaseUrl: '' });
      const response = await fetch(`${proxyBase}/api/chat`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer test-token',
          'content-type': 'application/json',
          cookie: 'sensitive=session',
          'x-amzn-oidc-identity': 'caller-controlled',
        },
        body: JSON.stringify({ text: 'Describe this tissue' }),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('application/x-ndjson');
      expect(await response.text()).toContain('assistant.completed');
      expect(JSON.parse(receivedBody)).toEqual({ text: 'Describe this tissue' });
      expect(receivedIdentity).toBeUndefined();
      expect(receivedCookie).toBeUndefined();
    } finally {
      proxy.kill();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it('aborts the upstream stream when the browser disconnects', async () => {
    let resolveClosed: (() => void) | undefined;
    const upstreamClosed = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });
    const upstream = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write('{"type":"run.started"}\n');
      const heartbeat = setInterval(() => res.write('{"type":"assistant.delta"}\n'), 50);
      res.on('close', () => {
        clearInterval(heartbeat);
        resolveClosed?.();
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const upstreamPort = (upstream.address() as AddressInfo).port;
    const proxyPort = 3700 + Math.floor(Math.random() * 100);
    const proxyBase = `http://127.0.0.1:${proxyPort}`;
    const proxy = spawnServer({
      DATA_DIR: dataDir,
      PORT: String(proxyPort),
      CHAT_API_URL: `http://127.0.0.1:${upstreamPort}`,
    });

    try {
      await waitForHealthy(proxyBase);
      const controller = new AbortController();
      const response = await fetch(`${proxyBase}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'Keep streaming' }),
        signal: controller.signal,
      });
      await response.body?.getReader().read();
      controller.abort();
      await Promise.race([
        upstreamClosed,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('upstream stream stayed open')), 2_000),
        ),
      ]);
    } finally {
      proxy.kill();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it('forwards trusted OIDC identity only when the ingress trust boundary is enabled', async () => {
    let receivedIdentity: string | undefined;
    const upstream = createServer((req, res) => {
      receivedIdentity = req.headers['x-amzn-oidc-identity'] as string | undefined;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"status":"ok"}');
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const upstreamPort = (upstream.address() as AddressInfo).port;
    const proxyPort = 3800 + Math.floor(Math.random() * 100);
    const proxyBase = `http://127.0.0.1:${proxyPort}`;
    const proxy = spawnServer({
      DATA_DIR: dataDir,
      PORT: String(proxyPort),
      CHAT_API_URL: `http://127.0.0.1:${upstreamPort}`,
      CHAT_TRUST_AUTH_HEADERS: 'true',
    });

    try {
      await waitForHealthy(proxyBase);
      const response = await fetch(`${proxyBase}/api/health`, {
        headers: { 'x-amzn-oidc-identity': 'verified-scientist' },
      });
      expect(response.status).toBe(200);
      expect(receivedIdentity).toBe('verified-scientist');
    } finally {
      proxy.kill();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it('returns 404 for unknown paths (no wildcard SPA fallback)', async () => {
    const res = await fetch(`${baseUrl}/definitely/not/a/route`);
    expect(res.status).toBe(404);
  });

  it('exits with a clear error when DATA_DIR is unset', async () => {
    const bad = spawnServer({ PORT: '3999', DATA_DIR: '' });
    const stderr: Buffer[] = [];
    bad.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk));
    const code = await new Promise<number | null>((resolve) => {
      bad.on('exit', (c) => resolve(c));
    });
    expect(code).toBe(1);
    expect(Buffer.concat(stderr).toString()).toContain('DATA_DIR is not set');
  });
});
