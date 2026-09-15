// Translates a pasted cloud-storage location into a fetchable HTTPS base URL,
// following the same "no trailing slash" convention as ROOT_URL — every call
// site prepends its own '/' when building a path under it.
export function resolveBucketUrl(input: string): string {
  const trimmed = input.trim().replace(/\/+$/, '');
  if (!trimmed) throw new Error('Enter a bucket URL.');

  const gsMatch = trimmed.match(/^gs:\/\/([^/]+)(\/.*)?$/i);
  if (gsMatch) {
    const [, bucket, path = ''] = gsMatch;
    return `https://storage.googleapis.com/${bucket}${path}`;
  }

  const s3Match = trimmed.match(/^s3:\/\/([^/]+)(\/.*)?$/i);
  if (s3Match) {
    const [, bucket, path = ''] = s3Match;
    return `https://${bucket}.s3.amazonaws.com${path}`;
  }

  if (/^https?:\/\//i.test(trimmed)) return trimmed;

  throw new Error('Enter a gs://, s3://, or https:// URL.');
}

const ROOT_URL_STORAGE_KEY = 'spatial-data-explorer:root-url';

// Persisted so a same-tab reload — e.g. onLoadSavedView's window.location.search
// navigation to apply a ?share= link — doesn't lose a connected bucket and fall
// back to this deployment's own (likely data-less) default origin, breaking
// every fetch a restored view makes. sessionStorage rather than localStorage:
// it survives a reload but not a fresh tab/session, so a stale bucket link
// doesn't linger indefinitely.
export function loadPersistedRootUrl(defaultRootUrl: string): string {
  try {
    return sessionStorage.getItem(ROOT_URL_STORAGE_KEY) || defaultRootUrl;
  } catch {
    return defaultRootUrl;
  }
}

export function persistRootUrl(rootUrl: string, defaultRootUrl: string): void {
  try {
    if (rootUrl === defaultRootUrl) sessionStorage.removeItem(ROOT_URL_STORAGE_KEY);
    else sessionStorage.setItem(ROOT_URL_STORAGE_KEY, rootUrl);
  } catch {
    // private/locked-down storage — the bucket connection just won't survive
    // a reload in this context, no worse than before this existed.
  }
}
