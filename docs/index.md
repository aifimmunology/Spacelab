# SpaceLab

[![CI](https://github.com/aifimmunology/spatial-data-explorer/actions/workflows/ci.yml/badge.svg)](https://github.com/aifimmunology/spatial-data-explorer/actions/workflows/ci.yml)

A React + deck.gl web app for visualizing multi-tissue and multi-modal spatial
data — tissue imagery, cell segmentations, annotations and transcripts from
Xenium, Atera and CellDIVE runs.

```{image} images/multi-tissue-page.png
:alt: Multi-tissue page
:width: 49%
```
```{image} images/single-tissue-page.png
:alt: Single-tissue page
:width: 49%
```

The workflow is three steps:

1. **Convert** your raw data into the app-ready format ({doc}`converting-data`).
2. **Serve** the `*_app_ready` directory with the app ({doc}`getting-started`, {doc}`deployment`).
3. **Customize** how each tissue appears by editing its manifest entry ({doc}`manifest`).

```{toctree}
:maxdepth: 2
:caption: User guide

getting-started
converting-data
manifest
using-the-app
deployment
```

```{toctree}
:maxdepth: 2
:caption: Developer guide

development
project-info
```
