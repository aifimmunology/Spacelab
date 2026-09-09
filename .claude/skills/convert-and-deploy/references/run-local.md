# Running the app locally

The same Docker image that serves in production, mounted against a local
`*_app_ready` directory.

## Docker (what ships)

The project's `build` skill automates this and is the canonical verification.
Manually, from the repo root:

```bash
docker build -t spatial-app .
docker run -e DATA_DIR=/spatial_data_dir -p 3000:3000 \
  -v /path/to/data_app_ready:/spatial_data_dir spatial-app
```

App + data at `http://localhost:3000/`; `curl -fsS http://localhost:3000/health`
returns `{"status":"healthy",…}` once the Express server is up (log line:
`deck.gl Express server running on http://0.0.0.0:3000`).

Notes that matter:

- `DATA_DIR` must be the **`*_app_ready`** directory — the one holding
  `tissue-set-manifest.json`. Pointing it at the parent (the `-o` base) gives a
  running app with zero tissues.
- `server.js` exits immediately with a message if `DATA_DIR` is unset.
- The image bakes in the built frontend: rebuild after any source change, since a
  running container will not pick up edits.
- Port 3000 already in use → `docker ps`, `docker stop <id>`, retry.
- Mount the host path read-only (`:ro`) when the data is precious; the app only
  reads.
- No real data handy? Mount the committed synthetic fixture — this is what CI
  does:
  ```bash
  docker run -e DATA_DIR=/spatial_data_dir -p 3000:3000 \
    -v "$PWD/tests/fixtures/synthetic-data:/spatial_data_dir" spatial-app
  ```

## Dev server (editing the app, not the data)

```bash
DATA_DIR=/path/to/data_app_ready bun run dev     # http://localhost:3000/, hot reload
DATA_DIR=tests/fixtures/synthetic-data bun run dev
```

A dev-only Vite plugin (`serveDataDir` in `vite.config.ts`) serves `DATA_DIR` at
the same origin, mirroring `server.js`. Production is unaffected. Use this for
iteration; verify with the Docker build before shipping.

## Iframe harness (mimic the public-facing app)

The deployed app runs inside an iframe that masks the public URL. To reproduce:

1. run the dev server (or the container) on `localhost:3000`
2. `python3 -m http.server 8080`, then open
   `http://localhost:8080/dev/iframe-test.html`

Worth doing when debugging anything about sizing, focus, fullscreen, or download
behavior, which differ inside an iframe.

## Sanity checks when the app loads but shows nothing

```bash
python3 .claude/skills/convert-and-deploy/scripts/validate_app_ready.py /path/to/data_app_ready
curl -s http://localhost:3000/tissue-set-manifest.json | head -c 300
```

The manifest must be served from the data root; the app builds every data URL as
`<root>/<manifest-key>-spatial-viz.zarr/…`. A 404 there means `DATA_DIR` is wrong
or the mount is missing. See `troubleshooting.md`.
