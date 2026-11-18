import type { OrthographicViewState } from '@deck.gl/core';

export const APP_VERSION = '0.30.2';

// GitHub Pages redeploys the docs on every push to main (docs.yml), so this always
// shows the latest docs. Update it if the repo is renamed.
export const DOCS_URL = 'https://aifimmunology.github.io/Spacelab/';

// ui
export const ICON_HEIGHT: number = 25;
export const ICON_WIDTH: number = 25;

// Mouse-wheel zoom for the tissue and UMAP views: deck.gl's default speed is 0.01.
export const SCROLL_ZOOM_SPEED = 0.0075;

// Behind the tissue image, the UMAP and the gallery thumbnails.
export const VIEWER_BACKGROUND = { light: '#e8e8e8', dark: '#000' } as const;
// The page behind the gallery cards: a neutral step behind white in light mode, so
// white cards read as raised surfaces on it.
export const PAGE_BACKGROUND = { light: '#ededed', dark: '#0f0f0f' } as const;
// Letterboxing around the gallery thumbnails, in both themes: the thumbnails are
// rendered on black, so any other color frames each one as a black slab in bars.
export const THUMBNAIL_BACKGROUND = '#000';
export const HEADER_HEIGHT = 55; // affects header height and vertical side menu width

// data locations
// Guarded so pure-logic modules that import constants can load in a node test
// environment (no window); in the browser this always takes the first branch.
export const ROOT_URL =
  typeof window !== 'undefined'
    ? window.location.protocol +
      '//' +
      window.location.hostname +
      (window.location.port ? `:${window.location.port}` : '') +
      window.location.pathname.replace(/\/+$/, '')
    : '';
// SpatialData points.zarr written as a Hilbert LOD store (src/hlod) streams
// transcripts by viewport. `?hlod=off` in the URL ignores it and falls back to
// the whole-gene parquet path, for comparing the two.
export const HLOD_TRANSCRIPTS_ENABLED =
  typeof window === 'undefined' ||
  new URLSearchParams(window.location.search).get('hlod') !== 'off';

// Decoded image tiles kept for panning back, per image layer; each tile is held
// once in JS and again as GPU textures. deck.gl's default (5x the visible tiles,
// no byte cap) reached several hundred MB on 4-channel 1024px tiles.
export const IMAGE_TILE_CACHE_BYTES = 256 * 1024 * 1024;

export const IMAGE_URL = 'http://localhost:8000/LuCa-7color_Scan.ome.tif';
export const H5AD_PATH = 'xenium_TIS02790-001_adata_scvi_cellcharter.h5ad';

// data config
export const omeTiffScaleFactor = 4.7058823;

// for ome-tiff channels
export const contrastSliderMin = 0;
export const contrastSliderMax = 10000;

export const DefaultTiffConfig = {
  channels: [
    {
      channel_number: 0,
      channel_name: 'Brightfield',
      color: [0, 26, 255],
      contrast: {
        min: 100,
        max: 10000,
        defaultLower: 100,
        defaultUpper: 10000,
      },
    },
    {
      channel_number: 1,
      channel_name: 'DAPI',
      color: [7, 245, 59],
      contrast: {
        min: 100,
        max: 10000,
        defaultLower: 100,
        defaultUpper: 10000,
      },
    },
  ],
};

// deckgl config
export const VIEW_ID = 'viv-layer';
export const INITIAL_VIEW_STATE: OrthographicViewState = {
  target: [3500, 7600],
  zoom: -3,
  minZoom: -4,
  maxZoom: 5,
};

// --- Cell-polygon resolution levels ---
// How many source vertices each level keeps, as a stride: 1 = every vertex,
// 2 = every other, 4 = every fourth. The actual [floats, step] pairs are
// derived per dataset from its `polygon_offset` (cells/.zattrs) by
// polygonResolutionLevels() in utils/functions, because that value varies —
// 50 floats (25 points) on most runs, 26 (13 points) on others. Hard-coding
// the pairs breaks both ways: too many vertices reads past the end of each
// polygon into zero-filled slots (a spike to the origin), too few with an odd
// step reads x and y out of phase.
export const POLYGON_RESOLUTION_STRIDES = {
  low: 4,
  medium: 2,
  high: 1,
} as const;

// A ring needs three distinct corners to have any area, so a coarse stride is
// relaxed rather than allowed to collapse a small polygon into a sliver.
export const MIN_POLYGON_DISTINCT_VERTICES = 3;

// --- Zoom-driven cell-polygon resolution ("Auto" in the cells settings) ---
// A cell is ~8-9 µm across, which the app scales to ~40 world units
// (omeTiffScaleFactor). Its on-screen size is that extent x 2^zoom, and the
// vertex budget only pays off once each polygon edge covers more than a pixel or
// two. These are the on-screen cell diameters (in CSS pixels) at which the next
// resolution level starts to be worth its vertices.
//
// `medium` is also where outline mode goes back to real outlines (below it,
// outlines are drawn as fills — see flattenOutlineToFill in CellsLayer), so it
// doubles as the zoom at which cell shape becomes readable. Each halving of this
// number pushes that transition one full zoom level further out: at a 40-unit
// cell extent, 8px triggers around zoom -2.3, 5px around -3.0, 4px around -3.3.
export const POLYGON_AUTO_RESOLUTION_PX = { medium: 5, high: 24 };

// Hysteresis on the level above: a level is entered at its threshold but only
// left once the cell shrinks to this fraction of it. Each boundary is
// load-bearing for three things at once — vertex count, whether culling is on,
// and (at low) whether outlines draw as fills — so bare thresholds let a user
// scrolling back and forth near one thrash full two-slot rebuilds and pop the
// rendering between outline and fill. The debounce collapses a single gesture;
// only a sticky band handles repeated ones.
export const POLYGON_AUTO_RESOLUTION_HYSTERESIS = 0.75;

// Fallback cell extent in world units (~8.5 µm x omeTiffScaleFactor) used when a
// dataset's measured extent is degenerate or non-finite. The measurement must
// never gate rendering — see geomReady in CellsLayer.
export const POLYGON_NOMINAL_CELL_EXTENT = 40;

// At medium/high resolution only the cells inside the view rect are uploaded to
// the GPU. The rect is grown by this fraction of its own width/height so a small
// pan reuses the geometry already built instead of rebuilding, and so the edges
// of the viewport don't go blank mid-gesture.
export const POLYGON_CULL_PADDING = 0.4;

// Quiet period after the last pan/zoom event before polygons are rebuilt, so a
// drag or a scroll-wheel zoom rebuilds once on settle rather than every frame.
export const POLYGON_CULL_DEBOUNCE_MS = 150;

// Default per-channel colors for the OME-Zarr image layer, applied by channel
// index — overrides the color baked into each dataset's omero metadata, so the
// default palette is configured here (app-level) rather than at data-prep time.
// Channels beyond this list fall back to the dataset's own omero color. Users can
// still recolor any channel via the Tissue layer color swatch.
export const CHANNEL_DEFAULT_COLORS: [number, number, number][] = [
  [0, 26, 255], // blue
  [0, 255, 0], // green
  [255, 0, 255], // pink / magenta
  [255, 255, 0], // yellow
  [0, 255, 255], // cyan
  [255, 0, 0], // red
];

// "C7C7C7" / "#c7c7c7" -> [199, 199, 199]; undefined when it isn't a 6-digit hex colour.
export const parseHexColor = (hex: unknown): [number, number, number] | undefined => {
  if (typeof hex !== 'string') return undefined;
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return undefined;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

// Max number of marker channels that can be displayed at once in the tissue image
// layer. This is viv's hard shader limit (MAX_CHANNELS) — viv throws
// ("N channels passed in, but only M are allowed") if more selections are passed.
// The app builds against @hms-dbmi/viv 0.20.1 (see package.json), whose limit is 6.
// Bump this only alongside a viv upgrade whose MAX_CHANNELS is higher.
export const MAX_ACTIVE_CHANNELS = 6;

// viv's image tile edge is the level-0 chunk edge. Above this, every tile fetch
// moves and decodes a whole oversized chunk (4096² uint16 = 32 MB per channel)
// and each cached tile holds that much in RAM and GPU memory, so the viewer
// warns. The converted format writes 1024² chunks.
export const LARGE_IMAGE_TILE_PX = 1024;

// A string (categorical) obs column with more groups than this isn't plotted —
// the legend and palette are unreadable well before that — and the cells menu
// says so instead. Applies to both data formats.
export const MAX_PLOTTABLE_CATEGORIES = 100;

// How many markers to display by default when seeding a fresh dataset. Fewer than
// the hard cap so the initial view isn't overloaded; falls back to whatever markers
// exist when the dataset carries fewer than this.
export const DEFAULT_ACTIVE_CHANNELS = 4;

export const ALLEN_COLORS = [
  [255, 255, 255], // white
  [130, 70, 255], // Purple
  [255, 235, 35], // Yellow
  [0, 165, 155], // Teal
  [255, 110, 0], // Orange
  [205, 15, 85], // Red
  [205, 235, 5], // green
  [100, 100, 255], // Blue
  [255, 0, 255], // Pink
  [220, 150, 0], // gold
];

// plotting colors
export const TRANSCRIPT_COLORS = [
  // institute colors
  [130, 70, 255], // Purple
  [255, 235, 35], // Yellow
  [0, 165, 155], // Teal
  [255, 110, 0], // Orange
  [205, 15, 85], // Red
  [205, 235, 5], // green
  [100, 100, 255], // Blue
  [255, 0, 255], // Pink
  [220, 150, 0], // gold

  [83, 102, 255], // Indigo
  [99, 255, 132], // Green
  [199, 199, 199], // Gray
];

export const COLOR_OPTIONS = {
  red: [255, 0, 0, 100],
  green: [0, 255, 0, 100],
  blue: [0, 0, 255, 100],
  yellow: [255, 255, 0, 100],
  purple: [128, 0, 128, 100],
  orange: [255, 165, 0, 100],
  pink: [255, 192, 203, 100],
};

export const ANNOTATION_COLORS: [number, number, number][] = [
  [150, 150, 150],
  [0, 57, 156],
  [69, 224, 148],
  [91, 75, 189],
  [250, 171, 211],
  [99, 36, 0],
  [214, 167, 25],
  [237, 15, 52],
  [8, 192, 213],
  [219, 115, 2],
  [84, 128, 163],
  [100, 100, 100],
  [66, 66, 66],
  [101, 224, 67],
  // here on are IH atlas colors
  [84, 128, 163],
  [183, 82, 40],
  [163, 120, 123],
  [248, 199, 85],
  [255, 127, 85],
  [163, 16, 1],
  [91, 57, 48],
  [31, 21, 21],
  [244, 173, 58],
  [30, 143, 100],
  [89, 127, 198],
  [246, 131, 27],
  [35, 60, 91],
  [177, 107, 114],
  [251, 182, 78],
  [204, 59, 24],
  [99, 166, 134],
  [252, 175, 135],
  [190, 110, 35],
  [49, 73, 55],
  [225, 96, 64],
  [213, 171, 171],
  [244, 206, 195],
  [174, 174, 176],
  [156, 100, 105],
  [101, 110, 104],
  [114, 175, 90],
  [183, 82, 40],
  [163, 16, 1],
  [0, 26, 154],
  [255, 127, 85],
  [126, 205, 173],
  [91, 57, 48],
  [120, 77, 71],
  [31, 21, 21],
  [244, 173, 58],
  [248, 199, 85],
  [138, 78, 28],
  [30, 143, 100],
  [89, 127, 198],
  [246, 131, 27],
  [103, 147, 164],
  [177, 107, 114],
  [251, 182, 78],
  [64, 107, 156],
  [43, 87, 119],
  [204, 59, 24],
  [99, 166, 134],
  [35, 60, 91],
  [252, 175, 135],
  [254, 220, 122],
  [149, 189, 161],
  [163, 16, 1],
  [213, 171, 171],
  [120, 27, 21],
  [244, 206, 195],
  [89, 137, 95],
  [219, 106, 46],
  [109, 159, 94],
  [174, 174, 176],
  [224, 96, 64],
  [156, 100, 105],
  [101, 110, 104],
  [114, 175, 90],
  [183, 82, 40],
  [244, 186, 129],
  [174, 207, 177],
  [217, 169, 150],
  [49, 73, 55],
  [91, 48, 6],
  [84, 128, 163],
  [142, 181, 215],
  [78, 105, 91],
  [7, 46, 119],
  [83, 126, 65],
  [222, 90, 7],
  [255, 127, 85],
  [190, 110, 35],
  [0, 26, 154],
  [126, 205, 173],
  [238, 161, 114],
  [59, 118, 193],
  [98, 128, 136],
  [54, 32, 39],
  [163, 120, 123],
  [134, 154, 148],
  [91, 57, 48],
  [70, 95, 50],
  [111, 114, 63],
  [120, 77, 71],
  [195, 209, 218],
  [78, 41, 39],
  [190, 76, 38],
  [148, 192, 173],
  [31, 21, 21],
  [187, 183, 136],
  [235, 195, 167],
  [140, 101, 39],
  [252, 219, 151],
  [244, 173, 58],
  [182, 215, 200],
  [248, 199, 85],
  [163, 183, 194],
  [124, 179, 142],
  [163, 158, 120],
  [199, 224, 198],
  [138, 78, 28],
  [61, 31, 21],
  [96, 84, 90],
];
