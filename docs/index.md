# SpaceLab

A React + deck.gl web app for visualizing multi-tissue and multi-modal spatial
data — tissue imagery, cell segmentations, annotations and transcripts from
Xenium, Atera and CellDIVE runs.

```{image} images/multi-tissue-page.jpg
:alt: Multi-tissue page
:width: 49%
```
```{image} images/single-tissue-page.jpg
:alt: Single-tissue page
:width: 49%
```

The workflow is three steps:

1. **Convert** your raw data into the app-ready format ({doc}`converting-data`).
2. **View** the `*_app_ready` directory with `spacelab` ({doc}`getting-started`).
3. **Customize** how each tissue appears by editing its manifest entry ({doc}`manifest`).

```{toctree}
:maxdepth: 2
:caption: User guide

getting-started
converting-data
manifest
using-the-app
```

```{toctree}
:maxdepth: 2
:caption: Developers

development
deployment
project-info
```
