# Running in Docker

The production image type-checks and builds the app, then serves it with
`server.js`, which serves both `dist/` and the data directory.

```bash
docker build -t spatial-app .
docker run -e DATA_DIR=/spatial_data_dir -p 3000:3000 \
  -v /path/to/data_app_ready:/spatial_data_dir spatial-app
```

The app and data are served at <http://localhost:3000/>.

To smoke-test the image without real data, generate the synthetic fixture with
`bun run fixture` and mount it instead (this is what CI does):

```bash
docker run -e DATA_DIR=/spatial_data_dir -p 3000:3000 \
  -v "$PWD/tests/fixtures/synthetic-data:/spatial_data_dir" spatial-app
```

## Iframe testing

The public-facing app is served inside an iframe on a public URL that masks the
app's own URL. To mimic that locally:

1. Run the dev server on `localhost:3000` (see {doc}`development`).
2. From the repo root, run `python3 -m http.server 8080`.
3. Open <http://localhost:8080/dev/iframe-test.html>.
