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
