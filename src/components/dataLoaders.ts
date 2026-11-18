import { useEffect, useState, useRef, useCallback } from 'react';
import * as zarr from 'zarrita';
import { describeDataLoadError } from '../utils/dataLoadError';
import { createCellScoreAccumulator, resolveScoreGenes } from '../utils/cellScores';

import { toNumberArray } from '../utils/functions';
import { readDataFrameIndex } from '../spatialdata/annData';
import { scaleAffine, transformFlatInPlace } from '../utils/affine';

import type {
  CellAnnotationColumn,
  CellAnnotationOptions,
  DataSetInfo,
  DataSetTranscriptsInfo,
  TilelayerDimensions,
  TranscriptsDropdownSelectionType,
  TiffConfig,
  TranscriptsData,
  ZarrGroupSource,
} from '../config/types';
import { omeTiffScaleFactor, CHANNEL_DEFAULT_COLORS, parseHexColor } from '../config/constants';
import {
  TRANSCRIPTS_ZARR_MAJOR_VERSION,
  CELLS_ZARR_MAJOR_VERSION,
} from '../config/supportedXeniumVersions';

// Cells actually in the dataset: the rows of the obs index (polygons and obs rows
// are in lockstep). The cells/ `number_cells` attr is NOT reliable: it is the source
// run's count, and older prep runs kept it after dropping the cells that had no
// label (e.g. 84,665 recorded against 67,778 real). A metadata-only read; null if
// the obs index can't be read, so the caller falls back to the attr.
export const loadCellRowCount = async (rootUrl: string, uuid: string): Promise<number | null> => {
  try {
    const obsUrl = `${rootUrl}/${uuid}-spatial-viz.zarr/cells/obs`;
    const obs = await zarr.open(new zarr.FetchStore(`${obsUrl}/`), { kind: 'group' });
    const indexKey = String((obs.attrs as Record<string, any>)._index ?? '_index');
    const index = await zarr.open(new zarr.FetchStore(`${obsUrl}/${indexKey}/`), {
      kind: 'array',
    });
    const rows = index.shape[0];
    return Number.isFinite(rows) && rows > 0 ? rows : null;
  } catch {
    return null;
  }
};

// The cells/ group's attrs, with `number_cells` corrected to the real cell count.
export const loadCellsInfo = async (rootUrl: string, uuid: string): Promise<DataSetInfo> => {
  const group = await zarr.open(new zarr.FetchStore(`${rootUrl}/${uuid}-spatial-viz.zarr/cells/`), {
    kind: 'group',
  });
  const attrs = group.attrs as unknown as DataSetInfo;
  const rows = await loadCellRowCount(rootUrl, uuid);
  return rows === null ? attrs : { ...attrs, number_cells: rows };
};

export const useDatssetInfo = (uuid: string | null, rootUrl: string) => {
  const [datasetInfo, setDatasetInfo] = useState<DataSetInfo>({
    major_version: 0,
    minor_version: 0,
    number_cells: 0,
    spatial_units: 'N/A',
  });
  const [datasetTranscriptsInfo, setDatasetTranscriptsInfo] = useState<DataSetTranscriptsInfo>({
    major_version: 0,
    minor_version: 0,
    name: '',
    number_genes: 0,
    number_rnas: 0,
    spatial_units: 'N/A',
  });
  const [datasetGenePanelInfo, setDatasetGenePanelInfo] = useState<Record<string, string | number>>(
    {},
  );

  // Whether the cells/ and transcripts/ groups exist in this dataset's zarr.
  // Drives whether the corresponding UI sections (sidebar, data info, help) are
  // shown. Reset on uuid change so a missing group in one dataset doesn't leak
  // into the next.
  const [cellsAvailable, setCellsAvailable] = useState<boolean>(false);
  const [transcriptsAvailable, setTranscriptsAvailable] = useState<boolean>(false);

  useEffect(() => {
    if (!uuid) return;

    setCellsAvailable(false);
    setTranscriptsAvailable(false);

    // get cells.zarr attrs
    const fetchCellAttrs = async () => {
      setDatasetInfo(await loadCellsInfo(rootUrl, uuid));
      setCellsAvailable(true);
    };

    const fetchTranscriptAttrs = async () => {
      const store = new zarr.FetchStore(`${rootUrl}/${uuid}-spatial-viz.zarr/transcripts`);
      const attrsGroup = await zarr.open(store, { kind: 'group' });
      const attrs = attrsGroup.attrs;
      setDatasetTranscriptsInfo(attrs as unknown as DataSetTranscriptsInfo);
      setTranscriptsAvailable(true);
    };

    const fetchGenePanelInfo = async () => {
      const response = await fetch(`${rootUrl}/${uuid}-spatial-viz.zarr/gene_panel.json`);
      const data = await response.json();
      const panelInfo = {
        Species: data.payload.panel.species,
        Tissue: data.payload.panel.tissue,
        Chemistry: `Xenium ${data.payload.chemistry.version}`,
        'Panel size': data.payload.panel.num_gene_targets,
      };
      setDatasetGenePanelInfo(panelInfo);
    };

    fetchCellAttrs()
      .then(() => {
        // validate data versions
        if (
          !CELLS_ZARR_MAJOR_VERSION.includes(datasetInfo.major_version) &&
          datasetInfo.major_version !== 0
        ) {
          console.warn(
            `Unsupported cells.zarr major version ${datasetInfo.major_version}. Supported major versions: ${CELLS_ZARR_MAJOR_VERSION.join(', ')}`,
          );
        }
      })
      .catch(() => {
        // cells/ group absent for this dataset — section stays hidden
        console.warn(`No cells/ group found for dataset ${uuid}.`);
      });

    fetchTranscriptAttrs()
      .then(() => {
        if (
          !TRANSCRIPTS_ZARR_MAJOR_VERSION.includes(datasetTranscriptsInfo.major_version) &&
          datasetTranscriptsInfo.major_version !== 0
        ) {
          console.warn(
            `Unsupported transcripts.zarr major version ${datasetTranscriptsInfo.major_version}. Supported major versions: ${TRANSCRIPTS_ZARR_MAJOR_VERSION.join(', ')}`,
          );
        }
      })
      .catch(() => {
        // transcripts/ group absent for this dataset — section stays hidden
        console.warn(`No transcripts/ group found for dataset ${uuid}.`);
      });

    fetchGenePanelInfo();
  }, [uuid, rootUrl]);

  return {
    datasetInfo,
    datasetTranscriptsInfo,
    datasetGenePanelInfo,
    cellsAvailable,
    transcriptsAvailable,
  };
};

export const useDZIMetadata = (uuid: string | null, rootUrl: string) => {
  const [dimensions, setDimensions] = useState<TilelayerDimensions>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!uuid) return;
    let isMounted = true;

    const _fetchMetadata = async () => {
      try {
        const dziSource = `${rootUrl}/${uuid}_morphology_focus_0000.dzi`;
        const response = await fetch(dziSource);

        if (!response.ok) {
          throw new Error(`Failed to fetch metadata: ${response.statusText}`);
        }

        const xmlText = await response.text();
        const dziXML = new DOMParser().parseFromString(xmlText, 'text/xml');

        const imageNode = dziXML.getElementsByTagName('Image')[0];
        const sizeNode = dziXML.getElementsByTagName('Size')[0];

        if (!imageNode || !sizeNode) {
          throw new Error('Invalid DZI format');
        }

        const overlap = Number(imageNode.getAttribute('Overlap'));
        if (overlap !== 0) {
          console.warn('Overlap parameter is nonzero and should be 0');
        }

        const scaler = 2.3529;

        if (isMounted) {
          setDimensions({
            height: Number(sizeNode.getAttribute('Height')) / scaler,
            width: Number(sizeNode.getAttribute('Width')) / scaler,
            tileSize: Number(imageNode.getAttribute('TileSize')) / scaler,
          });
        }
      } catch (err) {
        if (isMounted) {
          setError(err instanceof Error ? err.message : 'Failed to load metadata');
        }
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    };

    return () => {
      isMounted = false;
    };
  }, [uuid, rootUrl]);

  return { dimensions, loading, error };
};

// The allen format stores cells and transcripts in µm; the image is in pixels.
const ALLEN_TO_WORLD = scaleAffine(omeTiffScaleFactor);

export const allenCellsSource = (rootUrl: string, uuid: string): ZarrGroupSource => ({
  url: `${rootUrl}/${uuid}-spatial-viz.zarr/cells`,
  toWorld: ALLEN_TO_WORLD,
});

// Base of a tissue's alternative segmentations (manifest "segmentations").
export const allenSegmentationsSource = (rootUrl: string, uuid: string): ZarrGroupSource => ({
  url: `${rootUrl}/${uuid}-spatial-viz.zarr/cells/uns`,
  toWorld: ALLEN_TO_WORLD,
});

export const allenTranscriptsSource = (rootUrl: string, uuid: string): ZarrGroupSource => ({
  url: `${rootUrl}/${uuid}-spatial-viz.zarr/transcripts`,
  toWorld: ALLEN_TO_WORLD,
});

// Cell polygon vertices for a dataset. `enabled` defers the fetch: the vertex
// array is the largest single download in the app (~70 MB at 240k cells, ~200 MB
// at 1M), so it is held back until the tissue image is up and the app is
// interactive, then streamed in behind it. Callers must treat "not loaded yet"
// as a normal state, not a loading gate. `source` is the allen cells/ group or a
// SpatialData shapes.zarr: a polygon_offset attr plus the vertex array at
// `verticesPath` — uns/polygon_vertices for allen, polygon_vertices for shapes.zarr
// and for an alternative segmentation group.
export const usePolygonData = (
  source: ZarrGroupSource | null,
  uuid: string | null,
  enabled = true,
  verticesPath = 'uns/polygon_vertices',
) => {
  const [polygonOffset, setPolygonOffset] = useState<number>(0);
  const [polygonCoords, setPolygonCoords] = useState<Float32Array>(new Float32Array());

  const [loading, setLoading] = useState(false); // start false so welcome screen doesn't get stuck
  const [error, setError] = useState<string>();

  // Clearing on uuid change is separate from the fetch effect below, which is
  // gated on `enabled`: the previous tissue's vertices must be dropped the moment
  // the selection changes, not whenever the new fetch happens to become eligible.
  // Consumers key the polygon worker's geometry cache by uuid, so serving them
  // the old array under the new uuid would cache the wrong dataset's geometry.
  useEffect(() => {
    setPolygonCoords(new Float32Array());
    setPolygonOffset(0);
    setError(undefined);
  }, [uuid]);

  const sourceUrl = source?.url;
  const toWorld = source?.toWorld;
  useEffect(() => {
    if (!uuid || !enabled || !sourceUrl || !toWorld) return;

    let isMounted = true;
    setLoading(true);

    const loadZarr = async () => {
      try {
        const arrStore = new zarr.FetchStore(`${sourceUrl}/${verticesPath}/`);
        const z = await zarr.open(arrStore, { kind: 'array' });
        const arr = await zarr.get(z);

        const rawData = arr.data as Float32Array;
        transformFlatInPlace(rawData, toWorld);

        const groupStore = new zarr.FetchStore(`${sourceUrl}/`);
        const attrsGroup = await zarr.open(groupStore, { kind: 'group' });
        const attrs = attrsGroup.attrs as Record<string, any>;
        const polygonOffset = attrs.polygon_offset;

        if (isMounted) {
          setPolygonCoords(rawData);
          setPolygonOffset(polygonOffset);
        }
      } catch (err) {
        if (isMounted) {
          console.error(err);
          setError(describeDataLoadError(err));
        }
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    };

    loadZarr();

    return () => {
      isMounted = false;
    };
  }, [sourceUrl, toWorld, uuid, enabled, verticesPath]);

  // Drop this hook's reference to the vertex array once the consumer has handed
  // it to the polygon worker, which caches it for the dataset's lifetime. At 1M
  // cells the array is ~200 MB, and holding it in both places doubles that for
  // no reader — the cell count comes back from the worker. Safe against a
  // StrictMode double-effect because the caller's effect closure keeps the array
  // alive for its own re-run; only the React state reference is released.
  const releasePolygonCoords = useCallback(() => {
    setPolygonCoords((prev) => (prev.length > 0 ? new Float32Array() : prev));
  }, []);

  return {
    polygonOffset,
    polygonCoords,
    releasePolygonCoords,
    loading,
    error,
  };
};

// --- Cell annotations (obs) ---
// The three reads the cells layer's annotation dropdown makes. Categorical
// columns carry their categories as an attr.

export const loadCellAnnotationOptions = async (
  rootUrl: string,
  uuid: string,
): Promise<CellAnnotationOptions> => {
  const store = new zarr.FetchStore(`${rootUrl}/${uuid}-spatial-viz.zarr/cells/`);
  const group = await zarr.open(store, { kind: 'group' });
  const attrs = group.attrs as Record<string, any>;
  // Every obs column: the prep's annotation_dropdown_options first, in its
  // order, then any column it left out (the obs group's column-order).
  let obsColumns: string[] = [];
  try {
    const obs = await zarr.open(
      new zarr.FetchStore(`${rootUrl}/${uuid}-spatial-viz.zarr/cells/obs/`),
      { kind: 'group' },
    );
    const order = (obs.attrs as Record<string, any>)['column-order'];
    obsColumns = Array.isArray(order) ? order : [];
  } catch {
    // no obs group: the attr's list is all there is
  }
  const prepOrder: string[] = attrs.annotation_dropdown_options || [];
  return { options: [...new Set([...prepOrder, ...obsColumns])] };
};

// A categorical column is a group whose attrs hold `categories` (+ a `codes`
// array); anything else is read as a plain numeric array.
export const loadCellAnnotationColumn = async (
  rootUrl: string,
  uuid: string,
  key: string,
): Promise<CellAnnotationColumn> => {
  const colUrl = `${rootUrl}/${uuid}-spatial-viz.zarr/cells/obs/${key}/`;
  let categories: unknown;
  try {
    const group = await zarr.open(new zarr.FetchStore(colUrl), { kind: 'group' });
    categories = (group.attrs as Record<string, any>).categories;
  } catch {
    categories = undefined;
  }

  if (Array.isArray(categories)) {
    const codeStore = new zarr.FetchStore(`${colUrl}codes/`);
    const codes = await zarr.get(await zarr.open(codeStore, { kind: 'array' }));
    return { kind: 'categorical', categories, codes: codes.data as ArrayLike<number> };
  }

  const valArr = await zarr.open(new zarr.FetchStore(colUrl), { kind: 'array' });
  const valChunk = await zarr.get(valArr);
  return {
    kind: 'numeric',
    values: toNumberArray(valChunk.data as ArrayLike<number | bigint>),
  };
};

// The UMAP embedding (cells/obsm/X_umap, float32 [n_cells, 2], obs order) is read
// by the UMAP worker as interleaved [x0, y0, x1, y1, ...] — the layout deck.gl's
// binary position attribute takes directly.
export const umapUrl = (rootUrl: string, uuid: string) =>
  `${rootUrl}/${uuid}-spatial-viz.zarr/cells/obsm/X_umap/`;

// Whether the tissue has a 2-column cells/obsm/X_umap. Reads only the array's
// metadata, not its values.
export const hasUmapCoordinates = async (rootUrl: string, uuid: string): Promise<boolean> => {
  try {
    const arr = await zarr.open(new zarr.FetchStore(umapUrl(rootUrl, uuid)), { kind: 'array' });
    return arr.shape.length === 2 && arr.shape[1] === 2;
  } catch {
    return false;
  }
};

// Cell count for the "None" (all cells) annotation.
export const loadCellCount = async (rootUrl: string, uuid: string): Promise<number> =>
  (await loadCellsInfo(rootUrl, uuid)).number_cells;

// Cell barcodes: the obs index (cells/obs/cell_id), one per polygon, in the
// same order as the vertex array.
export const loadCellBarcodes = (rootUrl: string, uuid: string): Promise<string[]> =>
  readDataFrameIndex(
    zarr.root(new zarr.FetchStore(`${rootUrl}/${uuid}-spatial-viz.zarr/cells/obs`)),
  );

// `source` is the allen transcripts/ group or a SpatialData points.zarr:
// positions/<i> + q_scores/<i> per gene.
export const useTranscriptsData = (
  source: ZarrGroupSource | null,
  transcriptSelection: TranscriptsDropdownSelectionType,
  transcriptQualityScoreThreshold: number,
  maxPointsPerTranscript: number,
  uuid: string | null,
) => {
  const [transcriptsData, setTranscriptsData] = useState<TranscriptsData>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  const workerRef = useRef<Worker | null>(null);
  const pendingFetchesRef = useRef<Set<string>>(new Set());
  const transcriptsUrl = source?.url;
  const toWorld = source?.toWorld;

  // worker Lifecycle & Cache Reset
  useEffect(() => {
    // Cleared before the guard so leaving a tissue (landing page, or a
    // SpatialData tissue without points.zarr, which this hook sits out) drops
    // its point arrays.
    setTranscriptsData({});
    pendingFetchesRef.current.clear();
    if (!uuid || !transcriptsUrl) return;

    const worker = new Worker(new URL('./../workers/transcripts.worker.ts', import.meta.url), {
      type: 'module',
    });
    workerRef.current = worker;

    worker.onmessage = (event) => {
      const { type, payload } = event.data;

      if (type === 'SUCCESS') {
        setTranscriptsData((prev) => ({ ...prev, ...payload }));
        Object.keys(payload).forEach((key) => {
          pendingFetchesRef.current.delete(key);
        });
        setLoading(false);
      } else if (type === 'ERROR') {
        setError(payload);
        setLoading(false);
      }
    };

    worker.onerror = (err) => {
      console.error('Worker error:', err);
      setError('Worker encountered an error');
      setLoading(false);
    };

    return () => {
      worker.terminate();
      workerRef.current = null;
      pendingFetchesRef.current.clear();
    };
  }, [transcriptsUrl, toWorld, transcriptQualityScoreThreshold, maxPointsPerTranscript, uuid]);

  // fetching logic (diffing)
  useEffect(() => {
    if (!workerRef.current || !uuid) return;

    const currentSelectionLabels = new Set(transcriptSelection.map((s) => s.label));

    setTranscriptsData((prevData) => {
      const nextData = { ...prevData };
      let hasChanges = false;
      Object.keys(nextData).forEach((key) => {
        if (!currentSelectionLabels.has(key)) {
          delete nextData[key];
          hasChanges = true;
        }
      });
      return hasChanges ? nextData : prevData;
    });

    const itemsToFetch = transcriptSelection.filter((item) => {
      const isAlreadyLoaded = !!transcriptsData[item.label];
      const isBeingFetched = pendingFetchesRef.current.has(item.label);
      return !isAlreadyLoaded && !isBeingFetched;
    });

    if (itemsToFetch.length > 0) {
      setLoading(true);
      itemsToFetch.forEach((item) => {
        pendingFetchesRef.current.add(item.label);
      });

      workerRef.current.postMessage({
        transcriptsUrl,
        toWorld,
        transcriptSelection: itemsToFetch,
        transcriptQualityScoreThreshold,
        maxPointsPerTranscript,
      });
    }
  }, [
    transcriptSelection,
    transcriptsData,
    transcriptsUrl,
    toWorld,
    transcriptQualityScoreThreshold,
    maxPointsPerTranscript,
    uuid,
  ]);

  return { transcriptsData, loading, error };
};

// How a per-cell expression matrix X is stored: 'dense' or 'csc' can hand out one
// gene's column with a contiguous read; 'csr' (row-major) cannot, and null means
// there is no X. Any other anndata encoding is reported as-is.
export type ExpressionMatrixLayout = 'dense' | 'csc' | 'csr' | (string & {}) | null;

export const expressionMatrixLayout = (
  x: zarr.Array<zarr.DataType> | zarr.Group<zarr.Readable>,
): ExpressionMatrixLayout => {
  if (x instanceof zarr.Array) return 'dense';
  const encoding = (x.attrs as Record<string, unknown>)['encoding-type'];
  if (encoding === 'csc_matrix') return 'csc';
  if (encoding === 'csr_matrix') return 'csr';
  return typeof encoding === 'string' ? encoding : 'unknown';
};

const openAllenX = (ROOT_URL: string, uuid: string) =>
  zarr.open(
    zarr.root(new zarr.FetchStore(`${ROOT_URL}/${uuid}-spatial-viz.zarr/cells`)).resolve('X'),
  );

// The layout of an allen tissue's cells/X; null when it has none.
export const probeCellExpressionMatrix = async (
  ROOT_URL: string,
  uuid: string,
): Promise<ExpressionMatrixLayout> => {
  try {
    return expressionMatrixLayout(await openAllenX(ROOT_URL, uuid));
  } catch {
    return null;
  }
};

// A CSC X's column pointers: one entry per gene, read once per tissue.
let cscIndptrCache: { key: string; indptr: Promise<ArrayLike<number>> } | null = null;

// One gene's per-cell column of cells/X, dense or CSC. CSR is refused: a column
// would touch every row of the matrix.
const readCellExpressionColumn = async (
  ROOT_URL: string,
  uuid: string,
  colIdx: number,
): Promise<Float32Array> => {
  const x = await openAllenX(ROOT_URL, uuid);
  if (x instanceof zarr.Array) {
    const col = await zarr.get(x, [null, colIdx]);
    return new Float32Array(col.data as ArrayLike<number>);
  }
  const layout = expressionMatrixLayout(x);
  if (layout !== 'csc') throw new Error(`cells/X is ${layout}; expression needs a dense or CSC X`);
  const [nRows] = (x.attrs as Record<string, unknown>).shape as [number, number];
  const [indptrArr, indicesArr, dataArr] = await Promise.all(
    ['indptr', 'indices', 'data'].map((n) => zarr.open(x.resolve(n), { kind: 'array' })),
  );
  const key = `${ROOT_URL}\0${uuid}`;
  if (cscIndptrCache?.key !== key) {
    const indptr = zarr
      .get(indptrArr)
      .then((c) => toNumberArray(c.data as ArrayLike<number | bigint>));
    cscIndptrCache = { key, indptr };
    indptr.catch(() => {
      if (cscIndptrCache?.indptr === indptr) cscIndptrCache = null;
    });
  }
  const indptr = await cscIndptrCache.indptr;
  const out = new Float32Array(nRows);
  const [start, stop] = [indptr[colIdx], indptr[colIdx + 1]];
  if (stop === start) return out;
  const range = async (arr: zarr.Array<zarr.DataType>) =>
    toNumberArray(
      (await zarr.get(arr, [zarr.slice(start, stop)])).data as ArrayLike<number | bigint>,
    );
  const [indices, data] = await Promise.all([range(indicesArr), range(dataArr)]);
  // += sums duplicate entries, matching scipy.
  for (let k = 0; k < indices.length; k++) out[indices[k]] += data[k];
  return out;
};

// Gene names for the columns of cells/X (the dense per-cell expression matrix).
// Prefers the `X_gene_names` attr written by the prep script; falls back to the
// anndata var index array. Returns [] if neither is readable.
const loadCellExpressionGeneNames = async (ROOT_URL: string, uuid: string): Promise<string[]> => {
  try {
    const grpStore = new zarr.FetchStore(`${ROOT_URL}/${uuid}-spatial-viz.zarr/cells/`);
    const grp = await zarr.open(grpStore, { kind: 'group' });
    const fromAttr = (grp.attrs as Record<string, any>).X_gene_names;
    if (Array.isArray(fromAttr) && fromAttr.length > 0) return fromAttr as string[];
  } catch {
    // fall through to the var/_index path
  }
  try {
    const varGrpStore = new zarr.FetchStore(`${ROOT_URL}/${uuid}-spatial-viz.zarr/cells/var/`);
    const varGrp = await zarr.open(varGrpStore, { kind: 'group' });
    const indexKey = (varGrp.attrs as Record<string, any>)._index || '_index';
    const idxStore = new zarr.FetchStore(
      `${ROOT_URL}/${uuid}-spatial-viz.zarr/cells/var/${indexKey}/`,
    );
    const idxArr = await zarr.open(idxStore, { kind: 'array' });
    const idxChunk = await zarr.get(idxArr);
    return Array.from(idxChunk.data as ArrayLike<any>).map(String);
  } catch (e) {
    console.warn('Could not load cells.X gene names', e);
    return [];
  }
};

// Fetches a single gene's per-cell expression column from cells/X (dense,
// cell-indexed) for the "view as counts" cell-polygon coloring. Resolves the
// gene's column index via the X gene-name list, slices that column, and computes
// its [min, max] range (ignoring non-finite values). Cleared when uuid/gene is
// null (e.g. leaving counts mode). Gene names are cached per uuid to avoid
// re-fetching the index on every gene change.
const EXPRESSION_COLUMN_CACHE_LIMIT = 4;

export const useCellExpressionData = (
  ROOT_URL: string,
  uuid: string | null,
  geneName: string | null,
) => {
  const [expressionValues, setExpressionValues] = useState<Float32Array | null>(null);
  const [expressionRange, setExpressionRange] = useState<[number, number] | null>(null);
  const [loading, setLoading] = useState(false);
  // Which column the values belong to, so a gene or tissue switch never exposes the old one.
  const [valuesKey, setValuesKey] = useState<string | null>(null);
  const geneNamesRef = useRef<{ uuid: string | null; names: string[] }>({ uuid: null, names: [] });
  // A column read can touch every row chunk of X, so revisiting a gene (e.g. flipping
  // between UMAP colorings) must not re-read it. Capped: each column is ~4 MB at 1M cells.
  const columnCacheRef = useRef(
    new Map<string, { values: Float32Array; range: [number, number] }>(),
  );

  useEffect(() => {
    if (!uuid || !geneName) {
      setExpressionValues(null);
      setExpressionRange(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);

    const run = async () => {
      // gene-name list for the X columns (cached per dataset)
      let names = geneNamesRef.current.uuid === uuid ? geneNamesRef.current.names : [];
      if (names.length === 0) {
        names = await loadCellExpressionGeneNames(ROOT_URL, uuid);
        geneNamesRef.current = { uuid, names };
      }

      const colIdx = names.indexOf(geneName);
      if (colIdx === -1) {
        // gene not present in cells.X (e.g. expression matrix wasn't attached)
        if (!cancelled) {
          setExpressionValues(null);
          setValuesKey(`${ROOT_URL}\0${uuid}\0${geneName}`);
          setExpressionRange(null);
          setLoading(false);
        }
        return;
      }

      const cacheKey = `${ROOT_URL}\0${uuid}\0${geneName}`;
      const cached = columnCacheRef.current.get(cacheKey);
      if (cached) {
        columnCacheRef.current.delete(cacheKey);
        columnCacheRef.current.set(cacheKey, cached); // re-insert: Map order doubles as LRU order
        if (!cancelled) {
          setExpressionValues(cached.values);
          setValuesKey(cacheKey);
          setExpressionRange(cached.range);
          setLoading(false);
        }
        return;
      }

      const values = await readCellExpressionColumn(ROOT_URL, uuid, colIdx);

      let min = Infinity;
      let max = -Infinity;
      for (let i = 0; i < values.length; i++) {
        const v = values[i];
        if (Number.isFinite(v)) {
          if (v < min) min = v;
          if (v > max) max = v;
        }
      }

      const range: [number, number] = min <= max ? [min, max] : [0, 1];
      columnCacheRef.current.set(cacheKey, { values, range });
      while (columnCacheRef.current.size > EXPRESSION_COLUMN_CACHE_LIMIT) {
        columnCacheRef.current.delete(columnCacheRef.current.keys().next().value!);
      }
      if (!cancelled) {
        setExpressionValues(values);
        setValuesKey(cacheKey);
        setExpressionRange(range);
        setLoading(false);
      }
    };

    run().catch((err) => {
      console.error('Failed to load cell expression data:', err);
      if (!cancelled) {
        setExpressionValues(null);
        setValuesKey(`${ROOT_URL}\0${uuid}\0${geneName}`);
        setExpressionRange(null);
        setLoading(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [ROOT_URL, uuid, geneName]);

  const fresh = !!uuid && !!geneName && valuesKey === `${ROOT_URL}\0${uuid}\0${geneName}`;
  return {
    expressionValues: fresh ? expressionValues : null,
    expressionRange: fresh ? expressionRange : null,
    loading,
    // The load for this exact gene and tissue has finished (found or not).
    settled: fresh,
  };
};

// Per-cell weighted gene score from cells/X for the transcripts "Scores" view
// (see utils/cellScores for the exact semantics). Unlike the live counts hook,
// this is a plain async fn invoked on a "Calculate" click.
export const loadCellScores = async (
  ROOT_URL: string,
  uuid: string,
  genes: string[],
  weights: Record<string, number>,
  useZScore = false,
): Promise<{ scoreValues: Float32Array; scoreRange: [number, number]; missingGenes: string[] }> => {
  const names = await loadCellExpressionGeneNames(ROOT_URL, uuid);
  const { resolved, missingGenes } = resolveScoreGenes(names, genes, weights);

  if (resolved.length === 0) {
    return { scoreValues: new Float32Array(0), scoreRange: [0, 1], missingGenes };
  }

  const xStore = new zarr.FetchStore(`${ROOT_URL}/${uuid}-spatial-viz.zarr/cells/X/`);
  const xArr = await zarr.open(xStore, { kind: 'array' });

  const scores = createCellScoreAccumulator(useZScore);
  for (const { col, weight } of resolved) {
    const colData = await zarr.get(xArr, [null, col]);
    scores.add(colData.data as ArrayLike<number>, weight);
  }
  return { ...scores.result(), missingGenes };
};

export const useOMEZarrConfig = (loader: any, manifestChannels?: any[]) => {
  const [config, setConfig] = useState<TiffConfig | undefined>();

  useEffect(() => {
    // Wait until Viv loads the .zattrs metadata; no loader (landing page, or a
    // SpatialData tissue) means no config rather than the last tissue's.
    if (!loader?.metadata?.omero) {
      setConfig(undefined);
      return;
    }

    try {
      const omero = loader.metadata.omero;

      const channels = omero.channels.map((ch: any, idx: number) => {
        // Prefer contrast values from tissue-set-manifest.json (manually tunable)
        // over the values baked into the OME-Zarr at prep time (the same goes for `active`).
        // Match by label rather than index so a reordered zarr doesn't silently
        // apply the wrong contrast to the wrong channel.
        const mch = manifestChannels?.find((m: any) => m.label === ch.label);
        const win = mch?.window ?? ch.window;
        // Colour: manifest, then the app palette by channel index, then the dataset's own
        // omero colour for channels beyond the palette.
        const color = parseHexColor(mch?.color) ??
          CHANNEL_DEFAULT_COLORS[idx] ??
          parseHexColor(ch.color) ?? [255, 255, 255];

        return {
          channel_number: idx,
          channel_name: ch.label || `Channel ${idx}`,
          color,
          colorFromManifest: !!parseHexColor(mch?.color),
          active: mch?.active ?? ch.active ?? true,
          contrast: {
            min: win?.min ?? 0,
            max: win?.max ?? 65535,
            defaultLower: win?.start ?? 0,
            defaultUpper: win?.end ?? 30000,
          },
        };
      });

      setConfig({
        physical_size_x: 0.2125, // Fallback Xenium size, or grab from multiscales
        channels,
        contrastFromManifest: !!(manifestChannels && manifestChannels.length > 0),
      });
    } catch (err) {
      console.error('Error parsing OME-Zarr omero metadata:', err);
    }
  }, [loader, manifestChannels]);

  return { omeTiffConfig: config };
};
