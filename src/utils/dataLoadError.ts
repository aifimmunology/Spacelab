// A fetch that never got a response (offline, DNS, or CORS rejecting the
// request outright) throws a TypeError with no useful status/body — the
// browser gives no way to tell CORS apart from "the server is unreachable",
// so both read as a connectivity problem. Anything else means a response DID
// come back but couldn't be parsed/opened as the zarr data it should be.
// Picking the wrong one of these two messages points the user at the wrong
// thing to fix, so every zarr/data fetch failure should go through this.
export function describeDataLoadError(err: unknown): string {
  if (err instanceof TypeError) {
    return "Could not reach the data at this location — check the URL and the bucket's CORS settings.";
  }
  return 'The data at this location may be truncated, malformed, or in an unsupported format.';
}
