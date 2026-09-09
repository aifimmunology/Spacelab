export const ASSISTANT_CONFIG_PATH = 'spatial-assistant-config.json';

export interface SpatialAssistantRuntimeConfig {
  enabled: boolean;
  /** Empty means the same-origin `/api` gateway. */
  apiBaseUrl: string;
}

const DISABLED_CONFIG: SpatialAssistantRuntimeConfig = { enabled: false, apiBaseUrl: '' };

export function parseAssistantRuntimeConfig(value: unknown): SpatialAssistantRuntimeConfig {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return DISABLED_CONFIG;
  const input = value as Record<string, unknown>;
  if (input.schemaVersion !== 1 || input.enabled !== true) return DISABLED_CONFIG;
  const apiBaseUrl = typeof input.apiBaseUrl === 'string' ? input.apiBaseUrl.trim() : '';
  if (apiBaseUrl.length > 2_000 || /[\\?#\r\n]/.test(apiBaseUrl)) return DISABLED_CONFIG;
  if (apiBaseUrl) {
    // The client carries no model/service credential and uses same-origin
    // browser auth. Managed deployments must provision an ingress route on
    // their own origin rather than expose an internal model service directly.
    if (!apiBaseUrl.startsWith('/') || apiBaseUrl.startsWith('//')) return DISABLED_CONFIG;
    try {
      const base = new URL(
        typeof window === 'undefined' ? 'http://localhost/' : window.location.href,
      );
      const parsed = new URL(apiBaseUrl, base);
      if (parsed.origin !== base.origin || parsed.search || parsed.hash) return DISABLED_CONFIG;
      if (parsed.username || parsed.password) return DISABLED_CONFIG;
      const normalizedPath = parsed.pathname.replace(/\/+$/, '');
      return { enabled: true, apiBaseUrl: normalizedPath || '' };
    } catch {
      return DISABLED_CONFIG;
    }
  }
  return { enabled: true, apiBaseUrl: '' };
}

export async function loadAssistantRuntimeConfig(
  signal?: AbortSignal,
): Promise<SpatialAssistantRuntimeConfig> {
  try {
    const response = await fetch(new URL(ASSISTANT_CONFIG_PATH, document.baseURI), {
      cache: 'no-store',
      signal,
    });
    if (!response.ok) return DISABLED_CONFIG;
    return parseAssistantRuntimeConfig(await response.json());
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return DISABLED_CONFIG;
  }
}
