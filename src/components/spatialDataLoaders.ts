// Loaders for tissues stored as scverse SpatialData (manifest
// `dataSourceType: "spatialData"`). Mirrors dataLoaders.ts hook-for-hook with
// the same return shapes, so each layer picks its source with one branch. The
// layout differences they absorb:
//   image       images/<name>, OME-NGFF 0.5 in zarr v3 (viv reads it directly)
//   cells       shapes/<name>/shapes.parquet — GeoParquet WKB outlines
//   annotations tables/<table>/obs — anndata 0.2.0 encodings
//   expression  tables/<table>/X — dense or CSC (CSR is refused)
//   transcripts points/<name>/points.parquet — one unsorted table of all genes
// A store run through data/prep_spatialdata.py also has a shapes.zarr sidecar
// in the allen layout and a points.zarr Hilbert LOD store (useSpatialDataSidecars);
// layers then read those, and the parquet hooks here sit idle.
// Heavy reads (polygons, transcript scans, the expression matrix) run in
// workers; see the spatialdata*.worker.ts files. Cells are in TABLE order
// everywhere (see spatialdata/cells).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as zarr from 'zarrita';
import { loadOmeZarr } from '@hms-dbmi/viv';

import type {
  CellAnnotationColumn,
  CellAnnotationOptions,
  DataSetInfo,
  DataSetTranscriptsInfo,
  DataSourceType,
  SpatialDataElementNames,
  TiffConfig,
  TissueEntry,
  TranscriptsData,
  TranscriptsDropdownSelectionType,
  ZarrGroupSource,
} from '../config/types';
import { CHANNEL_DEFAULT_COLORS, parseHexColor } from '../config/constants';
import { type ExpressionMatrixLayout, expressionMatrixLayout } from './dataLoaders';
import { finiteRange } from '../utils/cellScores';
import { readDataFrameColumn, readDataFrameIndex } from '../spatialdata/annData';
import { annotationColumns, displayCellCount, resolveCellsLayout } from '../spatialdata/cells';
import { channelWindow } from '../spatialdata/channelWindow';
import { openParquet, rowCount } from '../spatialdata/parquet';
import { resolveSidecars, type SpatialDataSidecars } from '../spatialdata/sidecars';
import {
  elementToWorld,
  openSpatialDataStore,
  pickElement,
  resolveParquetFiles,
  type SpatialDataStore,
} from '../spatialdata/store';
import { unitScale } from '../spatialdata/transforms';

// Default contrast windows are computed on the finest pyramid level within
// this budget (2048², ~8 MB per uint16 channel): finer levels keep more of the
// bright detail that averaging-based pyramids smooth away, while staying
// cheap to fetch from a bucket at load.
const MAX_WINDOW_SAMPLE_PIXELS = 2048 * 2048;

export const resolveDataSourceType = (entry: TissueEntry | null | undefined): DataSourceType =>
  entry?.dataSourceType === 'spatialData' ? 'spatialData' : 'allenSpatialData';

const tableLocation = (store: SpatialDataStore, table: string) =>
  zarr.root(new zarr.FetchStore(`${store.url}/tables/${table}`));

// "0.2" -> [0, 2]
const parseVersion = (v: unknown): [number, number] => {
  const [major, minor] = String(v ?? '0.0')
    .split('.')
    .map((n) => Number.parseInt(n, 10));
  return [Number.isFinite(major) ? major : 0, Number.isFinite(minor) ? minor : 0];
};

type SidecarsState = SpatialDataSidecars & { resolved: boolean };
const UNRESOLVED_SIDECARS: SidecarsState = {
  resolved: false,
  cells: null,
  transcripts: null,
  hlod: null,
};
const NO_SIDECARS: SpatialDataSidecars = { cells: null, transcripts: null, hlod: null };

// Which prep sidecars this store has. Until `resolved`, a layer should start
// neither reader — the parquet fallback is the expensive one to start by mistake.
// The result is keyed by its inputs, so a tissue switch can't briefly hand the
// previous tissue's sources to the new uuid.
export const useSpatialDataSidecars = (
  rootUrl: string,
  uuid: string | null,
  elements?: SpatialDataElementNames,
): SidecarsState => {
  const [result, setResult] = useState<{ key: string; value: SpatialDataSidecars } | null>(null);
  const key = uuid ? `${rootUrl}|${uuid}|${JSON.stringify(elements ?? {})}` : null;

  useEffect(() => {
    if (!uuid || !key) return;
    let cancelled = false;
    openSpatialDataStore(rootUrl, uuid, elements)
      .then((store) => resolveSidecars(store, elements))
      .catch((err) => {
        console.warn(`Could not check SpatialData sidecars for ${uuid}:`, err);
        return NO_SIDECARS;
      })
      .then((value) => {
        if (!cancelled) setResult({ key, value });
      });
    return () => {
      cancelled = true;
    };
  }, [rootUrl, uuid, elements, key]);

  return useMemo(
    () =>
      result && result.key === key ? { resolved: true, ...result.value } : UNRESOLVED_SIDECARS,
    [result, key],
  );
};

const EMPTY_INFO: DataSetInfo = {
  major_version: 0,
  minor_version: 0,
  number_cells: 0,
  spatial_units: 'N/A',
};
const EMPTY_TRANSCRIPTS_INFO: DataSetTranscriptsInfo = {
  major_version: 0,
  minor_version: 0,
  name: '',
  number_genes: 0,
  number_rnas: 0,
  spatial_units: 'N/A',
};

// Counterpart of useDatssetInfo. SpatialData has no gene_panel.json, so the
// Gene Panel Info rows are what the store itself records.
export const useSpatialDataDatasetInfo = (
  uuid: string | null,
  rootUrl: string,
  elements?: SpatialDataElementNames,
) => {
  const [datasetInfo, setDatasetInfo] = useState<DataSetInfo>(EMPTY_INFO);
  const [datasetTranscriptsInfo, setDatasetTranscriptsInfo] =
    useState<DataSetTranscriptsInfo>(EMPTY_TRANSCRIPTS_INFO);
  const [datasetGenePanelInfo, setDatasetGenePanelInfo] = useState<Record<string, string | number>>(
    {},
  );
  const [cellsAvailable, setCellsAvailable] = useState(false);
  const [transcriptsAvailable, setTranscriptsAvailable] = useState(false);

  useEffect(() => {
    setCellsAvailable(false);
    setTranscriptsAvailable(false);
    if (!uuid) return;
    let cancelled = false;

    const run = async () => {
      const store = await openSpatialDataStore(rootUrl, uuid, elements);
      const sdAttrs = store.rootAttrs.spatialdata_attrs ?? {};
      const [major, minor] = parseVersion(sdAttrs.version);

      const tableName = pickElement(store, 'tables', elements?.table);
      const nGenes = tableName
        ? (store.nodes.get(`tables/${tableName}/var/_index`)?.shape?.[0] ?? 0)
        : 0;
      const panel: Record<string, string | number> = {};
      if (nGenes) panel['Panel size'] = nGenes;
      if (sdAttrs.spatialdata_software_version) {
        panel.SpatialData = sdAttrs.spatialdata_software_version;
      }
      if (store.rootAttrs.spatialdata_io_reader)
        panel.Reader = store.rootAttrs.spatialdata_io_reader;
      if (!cancelled) setDatasetGenePanelInfo(panel);

      const cells = resolveCellsLayout(store, elements).then(async (layout) => {
        if (cancelled || !layout) return;
        const nCells = await displayCellCount(store, layout, elements);
        if (cancelled) return;
        setDatasetInfo({
          major_version: major,
          minor_version: minor,
          name: layout.shapesName,
          number_cells: nCells,
          spatial_units: 'microns',
        });
        setCellsAvailable(true);
      });

      const pointsName = pickElement(store, 'points', elements?.points);
      const transcripts = (async () => {
        if (!pointsName) return;
        // points.zarr records the count; otherwise sum every part's footer.
        const sidecars = await resolveSidecars(store, elements);
        let numberRnas = sidecars.transcripts?.numberRnas || sidecars.hlod?.numberRnas;
        if (!numberRnas) {
          const files = await resolveParquetFiles(
            `${store.url}/points/${pointsName}/points.parquet`,
          );
          if (files.length === 0) return;
          const rows = await Promise.all(
            files.map(async (f) => rowCount((await openParquet(f)).metadata)),
          );
          numberRnas = rows.reduce((a, b) => a + b, 0);
        }
        if (cancelled) return;
        setDatasetTranscriptsInfo({
          major_version: major,
          minor_version: minor,
          name: pointsName,
          number_genes: nGenes,
          number_rnas: numberRnas,
          spatial_units: 'microns',
        });
        setTranscriptsAvailable(true);
      })();

      await Promise.all([
        cells.catch((err) => console.warn(`No cells for SpatialData dataset ${uuid}:`, err)),
        transcripts.catch((err) =>
          console.warn(`No transcripts for SpatialData dataset ${uuid}:`, err),
        ),
      ]);
    };

    run().catch((err) => console.warn(`Could not open SpatialData store for ${uuid}:`, err));
    return () => {
      cancelled = true;
    };
  }, [uuid, rootUrl, elements]);

  return {
    datasetInfo,
    datasetTranscriptsInfo,
    datasetGenePanelInfo,
    cellsAvailable,
    transcriptsAvailable,
  };
};

// Counterpart of usePolygonData: same deferral via `enabled`, same clear-on-uuid
// rule, same release-after-handoff contract. The decode runs in a one-shot
// worker that transfers the finished array back.
export const useSpatialDataPolygonData = (
  rootUrl: string,
  uuid: string | null,
  enabled = true,
  elements?: SpatialDataElementNames,
) => {
  const [polygonOffset, setPolygonOffset] = useState<number>(0);
  const [polygonCoords, setPolygonCoords] = useState<Float32Array>(new Float32Array());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  // See usePolygonData: the previous tissue's vertices must go the moment the
  // selection changes, or the polygon worker caches them under the new uuid.
  useEffect(() => {
    setPolygonCoords(new Float32Array());
    setPolygonOffset(0);
    setError(undefined);
  }, [uuid]);

  useEffect(() => {
    if (!uuid || !enabled) return;
    setLoading(true);
    const worker = new Worker(new URL('../workers/spatialdataShapes.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (event) => {
      const msg = event.data;
      if (msg.type === 'DONE') {
        if (msg.nMissing > 0 || msg.nUnmatched > 0) {
          console.warn(
            `SpatialData cells: ${msg.nMissing} table rows have no outline, ` +
              `${msg.nUnmatched} outlines have no table row.`,
          );
        }
        setPolygonCoords(msg.polygonCoords);
        setPolygonOffset(msg.polygonOffset);
      } else {
        console.error('SpatialData shapes worker:', msg.message);
        setError(msg.message);
      }
      setLoading(false);
      worker.terminate();
    };
    worker.onerror = (err) => {
      console.error('SpatialData shapes worker error:', err);
      setError('Failed to load cell outlines');
      setLoading(false);
    };
    worker.postMessage({ rootUrl, uuid, elements });
    return () => worker.terminate();
  }, [rootUrl, uuid, enabled, elements]);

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

// --- Cell annotations (counterparts of dataLoaders' loadCellAnnotation*) ---

export const loadSpatialDataCellAnnotationOptions = async (
  rootUrl: string,
  uuid: string,
  elements?: SpatialDataElementNames,
): Promise<CellAnnotationOptions> => {
  const store = await openSpatialDataStore(rootUrl, uuid, elements);
  const layout = await resolveCellsLayout(store, elements);
  // "None" first, as the allen prep script writes annotation_dropdown_options.
  const options = layout ? ['None', ...annotationColumns(store, layout)] : [];
  return { options };
};

export const loadSpatialDataCellAnnotationColumn = async (
  rootUrl: string,
  uuid: string,
  key: string,
  elements?: SpatialDataElementNames,
): Promise<CellAnnotationColumn> => {
  const store = await openSpatialDataStore(rootUrl, uuid, elements);
  const layout = await resolveCellsLayout(store, elements);
  if (!layout?.tableName) throw new Error('This SpatialData store has no cell table');
  return readDataFrameColumn(tableLocation(store, layout.tableName).resolve('obs'), key);
};

// Cell barcodes: the joined table's obs index, in table order — the order the
// polygon worker indexes cells in. A store with no joined table has none.
export const loadSpatialDataCellBarcodes = async (
  rootUrl: string,
  uuid: string,
  elements?: SpatialDataElementNames,
): Promise<string[]> => {
  const store = await openSpatialDataStore(rootUrl, uuid, elements);
  const layout = await resolveCellsLayout(store, elements);
  if (!layout?.tableName) throw new Error('This SpatialData store has no cell table');
  return readDataFrameIndex(tableLocation(store, layout.tableName).resolve('obs'));
};

// UMAP embedding of the joined cell table (tables/<table>/obsm/X_umap), in table
// order — the order the polygon worker indexes cells in. Availability is read
// from the consolidated metadata, so it costs no request.
const umapNodePath = (tableName: string) => `tables/${tableName}/obsm/X_umap`;

export const hasSpatialDataUmap = async (
  rootUrl: string,
  uuid: string,
  elements?: SpatialDataElementNames,
): Promise<boolean> => {
  const store = await openSpatialDataStore(rootUrl, uuid, elements);
  const layout = await resolveCellsLayout(store, elements);
  if (!layout?.tableName) return false;
  const shape = store.nodes.get(umapNodePath(layout.tableName))?.shape;
  return shape?.length === 2 && shape[1] === 2;
};

// URL of the embedding array, for the UMAP worker to read; null when the store has none.
export const resolveSpatialDataUmapUrl = async (
  rootUrl: string,
  uuid: string,
  elements?: SpatialDataElementNames,
): Promise<string | null> => {
  const store = await openSpatialDataStore(rootUrl, uuid, elements);
  const layout = await resolveCellsLayout(store, elements);
  return layout?.tableName ? `${store.url}/${umapNodePath(layout.tableName)}/` : null;
};

// The cells' shapes element (where alternative segmentations sit) and its
// transform to image pixels; null when the store has no cells layout.
export const loadSpatialDataShapesSource = async (
  rootUrl: string,
  uuid: string,
  elements?: SpatialDataElementNames,
): Promise<ZarrGroupSource | null> => {
  const store = await openSpatialDataStore(rootUrl, uuid, elements);
  const layout = await resolveCellsLayout(store, elements);
  if (!layout) return null;
  const path = `shapes/${layout.shapesName}`;
  return {
    url: `${store.url}/${path}`,
    toWorld: await elementToWorld(store, layout.imageName, path),
  };
};

export const loadSpatialDataCellCount = async (
  rootUrl: string,
  uuid: string,
  elements?: SpatialDataElementNames,
): Promise<number> => {
  const store = await openSpatialDataStore(rootUrl, uuid, elements);
  return (await resolveCellsLayout(store, elements))?.nCells ?? 0;
};

// --- Transcripts ---

// Counterpart of TranscriptsLayer's useTranscriptAvailability: the gene list
// is the table's var index (the panel); control codewords in the points'
// feature column are not genes and are left out. A store with points but no
// table falls back to listing genes from the points themselves (a full scan).
export const useSpatialDataTranscriptNames = (
  uuid: string | null,
  rootUrl: string,
  elements?: SpatialDataElementNames,
) => {
  const [names, setNames] = useState<string[]>([]);
  const [isAvailable, setIsAvailable] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setNames([]);
    setIsAvailable(false);
    setError(null);
    if (!uuid) return;
    let cancelled = false;
    let worker: Worker | null = null;
    setLoading(true);

    const run = async () => {
      const store = await openSpatialDataStore(rootUrl, uuid, elements);
      const points = pickElement(store, 'points', elements?.points);
      if (!points) return [];
      const table = pickElement(store, 'tables', elements?.table);
      if (table) return readDataFrameIndex(tableLocation(store, table).resolve('var'));
      const w = new Worker(
        new URL('../workers/spatialdataTranscripts.worker.ts', import.meta.url),
        {
          type: 'module',
        },
      );
      worker = w;
      return new Promise<string[]>((resolve, reject) => {
        w.onmessage = (e) =>
          e.data.type === 'GENES_DONE' ? resolve(e.data.names) : reject(new Error(e.data.payload));
        w.postMessage({ type: 'INIT', rootUrl, uuid, elements });
        w.postMessage({ type: 'GENES' });
      });
    };

    run()
      .then((geneNames) => {
        if (cancelled) return;
        setNames(geneNames);
        setIsAvailable(geneNames.length > 0);
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn('SpatialData transcripts not reachable:', err);
        setError('Failed to load transcripts');
      })
      .finally(() => {
        worker?.terminate();
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      worker?.terminate();
    };
  }, [uuid, rootUrl, elements]);

  return { names, isAvailable, loading, error, selectedDatasetUUID: uuid };
};

type PairedDensity = { polygons: Uint32Array; counts: Uint8Array };

// Counterpart of useTranscriptsData (same diff-and-fetch contract and output).
// Differences: the worker lives for the whole dataset rather than being
// recreated on a threshold change — its per-gene cache is what makes a
// threshold change cheap here, where a fresh fetch means a full parquet scan —
// and it also serves the "Paired" density grid (loadPairedDensity), which the
// allen format reads precomputed from transcripts/density/gene.
export const useSpatialDataTranscriptsData = (
  rootUrl: string,
  transcriptSelection: TranscriptsDropdownSelectionType,
  transcriptQualityScoreThreshold: number,
  maxPointsPerTranscript: number,
  uuid: string | null,
  elements?: SpatialDataElementNames,
) => {
  const [transcriptsData, setTranscriptsData] = useState<TranscriptsData>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  const workerRef = useRef<Worker | null>(null);
  const pendingFetchesRef = useRef<Set<string>>(new Set());
  const densityRequestsRef = useRef(
    new Map<number, { resolve: (d: PairedDensity) => void; reject: (e: Error) => void }>(),
  );
  const densityCounterRef = useRef(0);
  // Bumped whenever sampled results are invalidated, so a LOAD still in flight
  // from before (old threshold, old cap) can't land in the fresh state.
  const generationRef = useRef(0);

  useEffect(() => {
    setTranscriptsData({});
    pendingFetchesRef.current.clear();
    generationRef.current++;
    setLoading(false); // a scan cut off by the switch would otherwise spin forever
    if (!uuid) return;

    const worker = new Worker(
      new URL('../workers/spatialdataTranscripts.worker.ts', import.meta.url),
      { type: 'module' },
    );
    workerRef.current = worker;
    const densityRequests = densityRequestsRef.current;

    worker.onmessage = (event) => {
      const { type, payload, requestId, generation } = event.data;
      if (type === 'SUCCESS') {
        if (generation !== generationRef.current) return;
        setTranscriptsData((prev) => ({ ...prev, ...payload }));
        Object.keys(payload).forEach((key) => {
          pendingFetchesRef.current.delete(key);
        });
        if (pendingFetchesRef.current.size === 0) setLoading(false);
      } else if (type === 'DENSITY_DONE') {
        densityRequests.get(requestId)?.resolve({
          polygons: event.data.polygons,
          counts: event.data.counts,
        });
        densityRequests.delete(requestId);
      } else if (type === 'ERROR') {
        if (requestId !== undefined && densityRequests.has(requestId)) {
          densityRequests.get(requestId)!.reject(new Error(payload));
          densityRequests.delete(requestId);
          return;
        }
        if (generation !== undefined && generation !== generationRef.current) return;
        setError(payload);
        // Unlike the allen hook, forget what was pending so a reselection retries.
        pendingFetchesRef.current.clear();
        setLoading(false);
      }
    };
    worker.onerror = (err) => {
      console.error('SpatialData transcripts worker error:', err);
      setError('Worker encountered an error');
      pendingFetchesRef.current.clear();
      setLoading(false);
    };
    worker.postMessage({ type: 'INIT', rootUrl, uuid, elements });

    return () => {
      worker.terminate();
      workerRef.current = null;
      pendingFetchesRef.current.clear();
      for (const r of densityRequests.values()) r.reject(new Error('Dataset closed'));
      densityRequests.clear();
    };
  }, [rootUrl, uuid, elements]);

  // A threshold/cap change invalidates every sampled result; the worker then
  // re-samples its cached points without re-scanning.
  useEffect(() => {
    setTranscriptsData({});
    pendingFetchesRef.current.clear();
    generationRef.current++;
  }, [transcriptQualityScoreThreshold, maxPointsPerTranscript]);

  // Same diffing as useTranscriptsData, plus telling the worker which genes'
  // points it may drop.
  useEffect(() => {
    const worker = workerRef.current;
    if (!worker || !uuid) return;

    const currentSelectionLabels = new Set(transcriptSelection.map((s) => s.label));
    worker.postMessage({ type: 'PRUNE', keep: [...currentSelectionLabels] });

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

    const itemsToFetch = transcriptSelection.filter(
      (item) => !transcriptsData[item.label] && !pendingFetchesRef.current.has(item.label),
    );
    if (itemsToFetch.length > 0) {
      setLoading(true);
      itemsToFetch.forEach((item) => {
        pendingFetchesRef.current.add(item.label);
      });
      worker.postMessage({
        type: 'LOAD',
        generation: generationRef.current,
        transcriptSelection: itemsToFetch,
        transcriptQualityScoreThreshold,
        maxPointsPerTranscript,
      });
    }
  }, [
    transcriptSelection,
    transcriptsData,
    transcriptQualityScoreThreshold,
    maxPointsPerTranscript,
    uuid,
  ]);

  const loadPairedDensity = useCallback(
    (gene: string, gridSize: number, capMax: number, targetMax: number) =>
      new Promise<PairedDensity>((resolve, reject) => {
        const worker = workerRef.current;
        if (!worker) {
          reject(new Error('Transcripts are not loaded'));
          return;
        }
        const requestId = ++densityCounterRef.current;
        densityRequestsRef.current.set(requestId, { resolve, reject });
        worker.postMessage({ type: 'DENSITY', requestId, gene, gridSize, capMax, targetMax });
      }),
    [],
  );

  return { transcriptsData, loading, error, loadPairedDensity };
};

// --- Cell expression ("Counts" + "Scores") ---

type ScoresResult = {
  scoreValues: Float32Array;
  scoreRange: [number, number];
  missingGenes: string[];
};

// Counterpart of useCellExpressionData + loadCellScores, sharing one worker so
// the expression matrix is read once per dataset. The worker is only started
// when counts or scores are first asked for — most sessions never are.
// The layout of the X in the table joined to a SpatialData store's cell outlines;
// null when there is no such table or it has no X.
export const probeSpatialDataExpressionMatrix = async (
  rootUrl: string,
  uuid: string,
  elements?: SpatialDataElementNames,
): Promise<ExpressionMatrixLayout> => {
  try {
    const store = await openSpatialDataStore(rootUrl, uuid, elements);
    const table = (await resolveCellsLayout(store, elements))?.tableName;
    if (!table) return null;
    const root = zarr.root(new zarr.FetchStore(`${store.url}/tables/${table}`));
    return expressionMatrixLayout(await zarr.open(root.resolve('X')));
  } catch {
    return null;
  }
};

export const useSpatialDataCellExpression = (
  rootUrl: string,
  uuid: string | null,
  geneName: string | null,
  elements?: SpatialDataElementNames,
) => {
  const [expressionValues, setExpressionValues] = useState<Float32Array | null>(null);
  const [expressionRange, setExpressionRange] = useState<[number, number] | null>(null);
  const [loading, setLoading] = useState(false);
  // Which column the values belong to, so a gene or tissue switch never exposes the old one.
  const [valuesKey, setValuesKey] = useState<string | null>(null);

  const workerRef = useRef<Worker | null>(null);
  const requestsRef = useRef(
    new Map<number, { resolve: (m: any) => void; reject: (e: Error) => void }>(),
  );
  const counterRef = useRef(0);

  // One worker per dataset, created on first request; dropped with the dataset.
  useEffect(() => {
    const requests = requestsRef.current;
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
      for (const r of requests.values()) r.reject(new Error('Dataset closed'));
      requests.clear();
    };
  }, [rootUrl, uuid, elements]);

  const request = useCallback(
    (msg: Record<string, unknown>): Promise<any> => {
      if (!uuid) return Promise.reject(new Error('No dataset selected'));
      if (!workerRef.current) {
        const worker = new Worker(
          new URL('../workers/spatialdataExpression.worker.ts', import.meta.url),
          { type: 'module' },
        );
        worker.onmessage = (event) => {
          const { requestId, type } = event.data;
          const pending = requestsRef.current.get(requestId);
          if (!pending) return;
          requestsRef.current.delete(requestId);
          if (type === 'ERROR') pending.reject(new Error(event.data.message));
          else pending.resolve(event.data);
        };
        worker.postMessage({ type: 'INIT', rootUrl, uuid, elements });
        workerRef.current = worker;
      }
      const requestId = ++counterRef.current;
      return new Promise((resolve, reject) => {
        requestsRef.current.set(requestId, { resolve, reject });
        workerRef.current!.postMessage({ ...msg, requestId });
      });
    },
    [rootUrl, uuid, elements],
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
    request({ type: 'COLUMN', gene: geneName })
      .then(({ values }: { values: Float32Array | null }) => {
        if (cancelled) return;
        setExpressionValues(values);
        setValuesKey(`${rootUrl}\0${uuid}\0${geneName}`);
        setExpressionRange(values ? (finiteRange(values) ?? [0, 1]) : null);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error('Failed to load cell expression data:', err);
        setExpressionValues(null);
        setValuesKey(`${rootUrl}\0${uuid}\0${geneName}`);
        setExpressionRange(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [rootUrl, uuid, geneName, request]);

  const loadScores = useCallback(
    (genes: string[], weights: Record<string, number>, useZScore = false): Promise<ScoresResult> =>
      request({ type: 'SCORES', genes, weights, useZScore }).then((m) => ({
        scoreValues: m.scoreValues,
        scoreRange: m.scoreRange,
        missingGenes: m.missingGenes,
      })),
    [request],
  );

  const fresh = !!uuid && !!geneName && valuesKey === `${rootUrl}\0${uuid}\0${geneName}`;
  return {
    expressionValues: fresh ? expressionValues : null,
    expressionRange: fresh ? expressionRange : null,
    loading,
    // The load for this exact gene and tissue has finished (found or not).
    settled: fresh,
    loadScores,
  };
};

// --- Image ---

export const loadSpatialDataImage = async (
  rootUrl: string,
  uuid: string,
  elements?: SpatialDataElementNames,
) => {
  const store = await openSpatialDataStore(rootUrl, uuid, elements);
  const image = pickElement(store, 'images', elements?.image);
  if (!image) throw new Error('No image element in this SpatialData store');
  return loadOmeZarr(`${store.url}/images/${image}`, { type: 'multiscales' });
};

// Counterpart of useOMEZarrConfig. A SpatialData image's omero block carries
// channel labels only — no color, window or active flag — so colors come from
// CHANNEL_DEFAULT_COLORS and windows (unless the manifest sets them) are
// computed from the finest level within MAX_WINDOW_SAMPLE_PIXELS (see
// channelWindow). Pixel size comes from the cells/points transform, in µm per
// image pixel.
export const useSpatialDataOMEZarrConfig = (
  loader: any,
  manifestChannels: any[] | undefined,
  rootUrl: string,
  uuid: string | null,
  elements?: SpatialDataElementNames,
) => {
  const [config, setConfig] = useState<TiffConfig | undefined>();

  useEffect(() => {
    setConfig(undefined);
    if (!loader?.metadata?.omero || !uuid) return;
    let cancelled = false;

    const run = async () => {
      const omero = loader.metadata.omero;
      // Levels run finest first. If none fits the budget (e.g. a single-scale
      // image), windows fall back to the defaults rather than read GBs.
      const levels: any[] = loader.data;
      const sampleLevel = levels.find((lv) => {
        const [h, w] = lv.shape.slice(-2);
        return h * w <= MAX_WINDOW_SAMPLE_PIXELS;
      });
      const channelKey = levels[0].labels.includes('c') ? 'c' : null;

      const channels = await Promise.all(
        omero.channels.map(async (ch: any, idx: number) => {
          const mch = manifestChannels?.find((m: any) => m.label === ch.label);
          let win = mch?.window ?? ch.window;
          if (!win && channelKey && sampleLevel) {
            const raster = await sampleLevel.getRaster({ selection: { [channelKey]: idx } });
            win = channelWindow(raster.data);
          }
          return {
            channel_number: idx,
            channel_name: ch.label || `Channel ${idx}`,
            color: parseHexColor(mch?.color) ?? CHANNEL_DEFAULT_COLORS[idx] ?? [255, 255, 255],
            colorFromManifest: !!parseHexColor(mch?.color),
            active: mch?.active ?? ch.active ?? true,
            contrast: {
              min: win?.min ?? 0,
              max: win?.max ?? 65535,
              defaultLower: win?.start ?? 0,
              defaultUpper: win?.end ?? 30000,
            },
          };
        }),
      );

      let physicalSize = 0.2125;
      try {
        const store = await openSpatialDataStore(rootUrl, uuid, elements);
        const image = pickElement(store, 'images', elements?.image);
        const shapes = pickElement(store, 'shapes', elements?.shapes);
        const points = pickElement(store, 'points', elements?.points);
        const ref = shapes ? `shapes/${shapes}` : points ? `points/${points}` : null;
        if (image && ref) physicalSize = 1 / unitScale(await elementToWorld(store, image, ref));
      } catch (err) {
        console.warn('SpatialData: no micron scale for the image; assuming 0.2125 µm/px', err);
      }

      if (!cancelled) {
        setConfig({
          physical_size_x: physicalSize,
          channels,
          contrastFromManifest: !!(manifestChannels && manifestChannels.length > 0),
        });
      }
    };

    run().catch((err) => {
      console.error('Error building SpatialData image channel config:', err);
      if (!cancelled) setConfig(undefined);
    });
    return () => {
      cancelled = true;
    };
  }, [loader, manifestChannels, rootUrl, uuid, elements]);

  return { omeTiffConfig: config };
};
