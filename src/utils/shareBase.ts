// Resolve the public-facing base URL used when generating share links.
//
// The base is read from the ?shareBase= query param. This is set by the proxy
// when the app is embedded in an iframe at a different origin (e.g.
// apps.allenimmunology.org embeds the app via allenimmunology.org/public/proxy/...).
// Without it, window.location.origin resolves to the proxy's internal origin, so
// share links would point at the proxy URL instead of the public one.
// The param value is the full public URL; we strip its search string so the
// generated share link is clean (?share=... only, no leftover params).
// Falls back to the current origin + pathname when the param is absent
// (local dev, internal deployments).

/** The subset of window.location this module reads (injectable for tests). */
export interface ShareBaseLocation {
  search: string;
  hostname: string;
  origin: string;
  pathname: string;
}

export function resolveShareBase(
  loc: ShareBaseLocation = window.location,
): string {
  const raw = new URLSearchParams(loc.search).get('shareBase');
  if (raw) {
    try {
      const u = new URL(raw);
      const isLocalhost = loc.hostname === 'localhost' || loc.hostname === '127.0.0.1';
      const ALLOWED_ORIGINS = new Set([
        'https://apps.allenimmunology.org',
        'https://allenimmunology.org',
        loc.origin,
      ]);
      // On localhost, accept any localhost shareBase (no phishing risk in local dev).
      // In production, restrict to the known public origins.
      const allowed = isLocalhost
        ? u.hostname === 'localhost' || u.hostname === '127.0.0.1'
        : ALLOWED_ORIGINS.has(u.origin);
      if (allowed) return u.origin + u.pathname;
    } catch {
      // malformed shareBase — fall through to default
    }
  }
  return loc.origin + loc.pathname;
}
