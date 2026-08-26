# Security Policy

## Reporting a vulnerability

Please do not open a public issue for suspected security problems. Instead,
report them privately via GitHub's
["Report a vulnerability"](https://github.com/aifimmunology/spatial-data-explorer/security/advisories/new)
flow for this repository.

We will acknowledge reports as quickly as we can and keep you informed as we
investigate.

## Scope notes

The app is a static viewer plus a read-only data server. Points worth knowing:

- `server.js` serves the entire `DATA_DIR` directory with permissive CORS
  (`Access-Control-Allow-Origin: *`). Only mount data you intend to make
  readable by anyone who can reach the server.
- Share links (`?shareBase=`) are restricted to an origin allowlist to prevent
  phishing-style redirects; see `src/utils/shareBase.ts`.
