# spacelab

Browser-based viewer for spatial transcriptomics data (Xenium, Atera, CellDIVE).

```bash
uvx spacelab /path/to/data_app_ready   # or: pip install spacelab && spacelab
```

Run `spacelab` with no argument to serve the current directory. The directory must
contain a `tissue-set-manifest.json` (the output of the conversion pipeline).

Options: `--port 3000`, `--host 127.0.0.1`, `--no-browser`.

See the [main repository](https://github.com/aifimmunology/spatial-data-explorer) for
converting data.
