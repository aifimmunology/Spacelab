# Getting started

## Prerequisites

- <a href="https://bun.sh" target="_blank">Bun</a> 

## Run the app locally

Install Bun:

```bash
curl -fsSL https://bun.sh/install | bash
```

Note: You may need to restart your terminal after install with `exec /bin/zsh` or `exec /bin/bash`.

Clone the repo and install dependencies
```bash
git clone https://github.com/aifimmunology/spatial-data-explorer.git
cd spatial-data-explorer
bun install
```

Run the app
```bash
bun run dev
```
The app is served at <http://localhost:3000/> where you can link to data in cloud storage 
or data served locally. 

To run the app with synthetic data provided in this repository:
```bash
DATA_DIR=tests/fixtures/synthetic-data bun run dev
```

To view other data locally, simply update `DATA_DIR` to point to the directory containing 
the data and `tissue-set-manifest.json`. See the next section ([Converting data](#converting-data)) to 
prepare your data to view in the app. 
