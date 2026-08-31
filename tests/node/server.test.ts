import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
