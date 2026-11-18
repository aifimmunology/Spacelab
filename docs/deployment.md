# Running in Docker

The production image type-checks and builds the app, then runs `server.js`, which serves both
the app (`dist/`) and the data folder.

```bash
docker build -t spatial-app .
docker run -e DATA_DIR=/spatial_data_dir -p 3000:3000 \
  -v /path/to/data_app_ready:/spatial_data_dir spatial-app
```

The app and data are served at <http://localhost:3000/>.

To test the image without real data, generate the synthetic dataset with `bun run fixture` and
mount it instead. CI does the same:

```bash
docker run -e DATA_DIR=/spatial_data_dir -p 3000:3000 \
  -v "$PWD/tests/fixtures/synthetic-data:/spatial_data_dir" spatial-app
```

## Iframe testing

The public app is shown inside an iframe on a public URL, which hides the app's own URL. To test
this locally:

1. Run the dev server on `localhost:3000` (see {doc}`development`).
2. From the repo root, run `python3 -m http.server 8080`.
3. Open <http://localhost:8080/dev/iframe-test.html>.
