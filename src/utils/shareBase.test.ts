import { describe, it, expect } from 'vitest';
import { resolveShareBase, type ShareBaseLocation } from './shareBase';

const prodLoc = (search: string): ShareBaseLocation => ({
  search,
  hostname: 'internal-proxy.example.org',
  origin: 'https://internal-proxy.example.org',
  pathname: '/apps/spatial/',
});

const localLoc = (search: string): ShareBaseLocation => ({
  search,
  hostname: 'localhost',
  origin: 'http://localhost:3000',
  pathname: '/',
});

describe('resolveShareBase', () => {
  it('falls back to origin + pathname without a shareBase param', () => {
    expect(resolveShareBase(prodLoc(''))).toBe('https://internal-proxy.example.org/apps/spatial/');
  });

  it('accepts the known public origins in production', () => {
    expect(resolveShareBase(prodLoc('?shareBase=https://apps.allenimmunology.org/spatial/'))).toBe(
      'https://apps.allenimmunology.org/spatial/',
    );
    expect(
      resolveShareBase(prodLoc('?shareBase=https://allenimmunology.org/public/proxy/spatial')),
    ).toBe('https://allenimmunology.org/public/proxy/spatial');
  });

  it('accepts the app own origin', () => {
    expect(
      resolveShareBase(prodLoc('?shareBase=https://internal-proxy.example.org/other/path')),
    ).toBe('https://internal-proxy.example.org/other/path');
  });

  it('rejects phishing-style origins in production and falls back', () => {
    const fallback = 'https://internal-proxy.example.org/apps/spatial/';
    for (const evil of [
      'https://evil.example.com/',
      'https://apps.allenimmunology.org.evil.com/', // suffix trick
      'https://allenimmunology.org.attacker.io/',
      'http://apps.allenimmunology.org/', // scheme downgrade → different origin
      'https://xn--allenimmunology-XYZ.org/', // lookalike
    ]) {
      expect(resolveShareBase(prodLoc(`?shareBase=${encodeURIComponent(evil)}`))).toBe(fallback);
    }
  });

  it('strips the query string from an accepted shareBase', () => {
    expect(
      resolveShareBase(
        prodLoc(
          '?shareBase=' +
            encodeURIComponent('https://apps.allenimmunology.org/spatial/?foo=1&bar=2'),
        ),
      ),
    ).toBe('https://apps.allenimmunology.org/spatial/');
  });

  it('falls back on a malformed shareBase URL', () => {
    expect(resolveShareBase(prodLoc('?shareBase=not%20a%20url'))).toBe(
      'https://internal-proxy.example.org/apps/spatial/',
    );
  });

  it('accepts any localhost shareBase during local dev', () => {
    expect(
      resolveShareBase(
        localLoc(`?shareBase=${encodeURIComponent('http://localhost:8080/iframe/')}`),
      ),
    ).toBe('http://localhost:8080/iframe/');
    expect(
      resolveShareBase(localLoc(`?shareBase=${encodeURIComponent('http://127.0.0.1:9999/x')}`)),
    ).toBe('http://127.0.0.1:9999/x');
  });

  it('still rejects non-localhost origins during local dev', () => {
    expect(
      resolveShareBase(localLoc(`?shareBase=${encodeURIComponent('https://evil.example.com/')}`)),
    ).toBe('http://localhost:3000/');
  });
});
