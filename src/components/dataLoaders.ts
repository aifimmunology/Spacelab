import { useEffect, useState, useRef, useCallback } from 'react';
import * as zarr from 'zarrita';
import { ROOT_URL } from '../config/constants';

import type {
  DataSetInfo,
  DataSetTranscriptsInfo,
  TilelayerDimensions,
  TranscriptsDropdownSelectionType,
  TiffConfig,
  TranscriptsData,
} from '../config/types';
import { omeTiffScaleFactor, nObsCutoff, CHANNEL_DEFAULT_COLORS } from '../config/constants';
import {
  TRANSCRIPTS_ZARR_MAJOR_VERSION,
  CELLS_ZARR_MAJOR_VERSION,
} from '../config/supportedXeniumVersions';

export const useDatssetInfo = (uuid: string | null) => {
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
      const store = new zarr.FetchStore(`${ROOT_URL}/${uuid}-spatial-viz.zarr/cell_info.zarr/`);
      const attrsGroup = await zarr.open(store, { kind: 'group' });
      const attrs = attrsGroup.attrs;
      setDatasetInfo(attrs as unknown as DataSetInfo);
      setCellsAvailable(true);
    };

    const fetchTranscriptAttrs = async () => {
      const store = new zarr.FetchStore(`${ROOT_URL}/${uuid}-spatial-viz.zarr/transformed_transcripts.zarr`);
      const attrsGroup = await zarr.open(store, { kind: 'group' });
      const attrs = attrsGroup.attrs;
      setDatasetTranscriptsInfo(attrs as unknown as DataSetTranscriptsInfo);
      setTranscriptsAvailable(true);
    };

    const fetchGenePanelInfo = async () => {
      const response = await fetch(`${ROOT_URL}/${uuid}-spatial-viz.zarr/gene_panel.json`);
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
  }, [uuid]);

  return {
    datasetInfo,
    datasetTranscriptsInfo,
    datasetGenePanelInfo,
    cellsAvailable,
    transcriptsAvailable,
  };
};

export const useDZIMetadata = (uuid: string | null) => {
  const [dimensions, setDimensions] = useState<TilelayerDimensions>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!uuid) return;
    let isMounted = true;

    const _fetchMetadata = async () => {
      try {
        const dziSource = `${ROOT_URL}/${uuid}_morphology_focus_0000.dzi`;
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
  }, [uuid]);

  return { dimensions, loading, error };
};

// Cell polygon vertices for a dataset. `enabled` defers the fetch: the vertex
// array is the largest single download in the app (~70 MB at 240k cells, ~200 MB
// at 1M), so it is held back until the tissue image is up and the app is
// interactive, then streamed in behind it. Callers must treat "not loaded yet"
// as a normal state, not a loading gate.
export const usePolygonData = (ROOT_URL: string, uuid: string | null, enabled = true) => {
  const [obsKeysForPlottingAnnotations, setObsKeysForPlottingAnnotations] = useState<string[]>([]);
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

  useEffect(() => {
    if (!uuid || !enabled) return;

    let isMounted = true;
    setLoading(true);

    const loadZarr = async () => {
      try {
        const arrStore = new zarr.FetchStore(
          `${ROOT_URL}/${uuid}-spatial-viz.zarr/cell_info.zarr/uns/polygon_vertices/`,
        );
        const z = await zarr.open(arrStore, { kind: 'array' });
        const arr = await zarr.get(z);

        const rawData = arr.data as Float32Array;
        for (let i = 0; i < rawData.length; i++) {
          rawData[i] = rawData[i] * omeTiffScaleFactor;
        }

        const groupStore = new zarr.FetchStore(`${ROOT_URL}/${uuid}-spatial-viz.zarr/cell_info.zarr/`);
        const attrsGroup = await zarr.open(groupStore, { kind: 'group' });
        const attrs = attrsGroup.attrs as Record<string, any>;
        const polygonOffset = attrs.polygon_offset;

        const obsGroups: string[] = attrs.obs_groups || [];
        const nUniqueObs: number[] = attrs.n_unique_obs || [];
        const obsKeysForPlottingAnnotations = obsGroups.filter(
          (_group, idx) => nUniqueObs[idx] <= nObsCutoff,
        );

        if (isMounted) {
          setPolygonCoords(rawData);
          setPolygonOffset(polygonOffset);
          setObsKeysForPlottingAnnotations(obsKeysForPlottingAnnotations);
        }
      } catch (err) {
        if (isMounted) {
          console.error(err);
          setError('CORS error - use http-server --cors or python CORS server');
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
  }, [ROOT_URL, uuid, enabled]);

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
    obsKeysForPlottingAnnotations,
    polygonOffset,
    polygonCoords,
    releasePolygonCoords,
    loading,
    error,
  };
};

export const useTranscriptsData = (
  ROOT_URL: string,
  transcriptSelection: TranscriptsDropdownSelectionType,
  transcriptQualityScoreThreshold: number,
  maxPointsPerTranscript: number,
  omeTiffScaleFactor: number,
  uuid: string | null,
) => {
  const [transcriptsData, setTranscriptsData] = useState<TranscriptsData>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  const workerRef = useRef<Worker | null>(null);
  const pendingFetchesRef = useRef<Set<string>>(new Set());

  // worker Lifecycle & Cache Reset
  useEffect(() => {
    if (!uuid) return;

    setTranscriptsData({});
    pendingFetchesRef.current.clear();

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
  }, [ROOT_URL, transcriptQualityScoreThreshold, maxPointsPerTranscript, omeTiffScaleFactor, uuid]);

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
        ROOT_URL,
        uuid, // Pass uuid down to the worker so it knows what to fetch
        transcriptSelection: itemsToFetch,
        transcriptQualityScoreThreshold,
        maxPointsPerTranscript,
        omeTiffScaleFactor,
      });
    }
  }, [
    transcriptSelection,
    transcriptsData,
    ROOT_URL,
    transcriptQualityScoreThreshold,
    maxPointsPerTranscript,
    omeTiffScaleFactor,
    uuid,
  ]);

  return { transcriptsData, loading, error };
};

// Gene names for the columns of cells/X (the dense per-cell expression matrix).
// Prefers the `X_gene_names` attr written by the prep script; falls back to the
// anndata var index array. Returns [] if neither is readable.
const loadCellExpressionGeneNames = async (ROOT_URL: string, uuid: string): Promise<string[]> => {
  try {
    const grpStore = new zarr.FetchStore(`${ROOT_URL}/${uuid}-spatial-viz.zarr/cell_info.zarr/`);
    const grp = await zarr.open(grpStore, { kind: 'group' });
    const fromAttr = (grp.attrs as Record<string, any>).X_gene_names;
    if (Array.isArray(fromAttr) && fromAttr.length > 0) return fromAttr as string[];
  } catch {
    // fall through to the var/_index path
  }
  try {
    const varGrpStore = new zarr.FetchStore(`${ROOT_URL}/${uuid}-spatial-viz.zarr/cell_info.zarr/var/`);
    const varGrp = await zarr.open(varGrpStore, { kind: 'group' });
    const indexKey = (varGrp.attrs as Record<string, any>)._index || '_index';
    const idxStore = new zarr.FetchStore(
      `${ROOT_URL}/${uuid}-spatial-viz.zarr/cell_info.zarr/var/${indexKey}/`,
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
export const useCellExpressionData = (
  ROOT_URL: string,
  uuid: string | null,
  geneName: string | null,
) => {
  const [expressionValues, setExpressionValues] = useState<Float32Array | null>(null);
  const [expressionRange, setExpressionRange] = useState<[number, number] | null>(null);
  const [loading, setLoading] = useState(false);
  const geneNamesRef = useRef<{ uuid: string | null; names: string[] }>({ uuid: null, names: [] });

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
          setExpressionRange(null);
          setLoading(false);
        }
        return;
      }

      const xStore = new zarr.FetchStore(`${ROOT_URL}/${uuid}-spatial-viz.zarr/cell_info.zarr/X/`);
      const xArr = await zarr.open(xStore, { kind: 'array' });
      const col = await zarr.get(xArr, [null, colIdx]);
      const values = new Float32Array(col.data as ArrayLike<number>);

      let min = Infinity;
      let max = -Infinity;
      for (let i = 0; i < values.length; i++) {
        const v = values[i];
        if (Number.isFinite(v)) {
          if (v < min) min = v;
          if (v > max) max = v;
        }
      }

      if (!cancelled) {
        setExpressionValues(values);
        setExpressionRange(min <= max ? [min, max] : [0, 1]);
        setLoading(false);
      }
    };

    run().catch((err) => {
      console.error('Failed to load cell expression data:', err);
      if (!cancelled) {
        setExpressionValues(null);
        setExpressionRange(null);
        setLoading(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [ROOT_URL, uuid, geneName]);

  return { expressionValues, expressionRange, loading };
};

// Computes a per-cell gene score = weighted mean of the selected genes'
// per-cell expression from cells/X: score(cell) = Σ(wᵢ·exprᵢ) / Σ(wᵢ), over the
// genes that resolve to a column in X. Used by the transcripts "Scores" view to
// color cell polygons (same viridis overlay as "Counts"). Unlike the live counts
// hook, this is a plain async fn invoked on a "Calculate" click.
// - Genes absent from cells/X are dropped entirely (returned in `missingGenes`)
//   and never contribute to numerator or denominator.
// - Per cell, non-finite expression entries are skipped (their weight excluded
//   from that cell's denominator) so NaNs don't poison a cell.
// - A cell with no finite contributions is left as NaN (rendered grey by viridis).
// - When `useZScore` is true, each gene's expression is standardized across cells
//   (subtract the gene's mean, divide by its population std) BEFORE the weighted
//   average, so genes on different expression scales contribute comparably. Genes
//   with zero variance contribute 0 (their std is treated as 1 to avoid /0).
export const loadCellScores = async (
  ROOT_URL: string,
  uuid: string,
  genes: string[],
  weights: Record<string, number>,
  useZScore = false,
): Promise<{ scoreValues: Float32Array; scoreRange: [number, number]; missingGenes: string[] }> => {
  const names = await loadCellExpressionGeneNames(ROOT_URL, uuid);

  const missingGenes: string[] = [];
  const resolved: { col: number; weight: number }[] = [];
  for (const gene of genes) {
    const colIdx = names.indexOf(gene);
    if (colIdx === -1) {
      missingGenes.push(gene);
      continue;
    }
    const w = weights[gene];
    resolved.push({ col: colIdx, weight: Number.isFinite(w) ? w : 1.0 });
  }

  if (resolved.length === 0) {
    return { scoreValues: new Float32Array(0), scoreRange: [0, 1], missingGenes };
  }

  const xStore = new zarr.FetchStore(`${ROOT_URL}/${uuid}-spatial-viz.zarr/cell_info.zarr/X/`);
  const xArr = await zarr.open(xStore, { kind: 'array' });

  let nCells = 0;
  let weightedSum: Float64Array | null = null;
  let weightTotal: Float64Array | null = null;

  for (const { col, weight } of resolved) {
    const colData = await zarr.get(xArr, [null, col]);
    const values = colData.data as ArrayLike<number>;
    if (!weightedSum) {
      nCells = values.length;
      weightedSum = new Float64Array(nCells);
      weightTotal = new Float64Array(nCells);
    }

    // When standardizing, first pass computes this gene's mean/std over finite
    // cells; zero variance falls back to std=1 so a flat gene contributes 0.
    let mean = 0;
    let std = 1;
    if (useZScore) {
      let sum = 0;
      let sumSq = 0;
      let count = 0;
      for (let i = 0; i < nCells; i++) {
        const v = values[i];
        if (Number.isFinite(v)) {
          sum += v;
          sumSq += v * v;
          count += 1;
        }
      }
      if (count > 0) {
        mean = sum / count;
        const variance = sumSq / count - mean * mean;
        std = variance > 0 ? Math.sqrt(variance) : 1;
      }
    }

    for (let i = 0; i < nCells; i++) {
      const v = values[i];
      if (Number.isFinite(v)) {
        const contribution = useZScore ? (v - mean) / std : v;
        weightedSum![i] += weight * contribution;
        weightTotal![i] += weight;
      }
    }
  }

  const scoreValues = new Float32Array(nCells);
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < nCells; i++) {
    const denom = weightTotal![i];
    const score = denom > 0 ? weightedSum![i] / denom : NaN;
    scoreValues[i] = score;
    if (Number.isFinite(score)) {
      if (score < min) min = score;
      if (score > max) max = score;
    }
  }

  return { scoreValues, scoreRange: min <= max ? [min, max] : [0, 1], missingGenes };
};

export const useOMEZarrConfig = (loader: any, manifestChannels?: any[]) => {
  const [config, setConfig] = useState<TiffConfig | undefined>();

  useEffect(() => {
    // Wait until Viv loads the .zattrs metadata
    if (!loader?.metadata?.omero) return;

    try {
      const omero = loader.metadata.omero;

      const channels = omero.channels.map((ch: any, idx: number) => {
        // Convert the NGFF Hex "FF0000" string back to RGB [255, 0, 0] for Deck.gl
        const hex = ch.color || 'FFFFFF';
        const r = parseInt(hex.substring(0, 2), 16);
        const g = parseInt(hex.substring(2, 4), 16);
        const b = parseInt(hex.substring(4, 6), 16);

        // Prefer the app-level default palette (by channel index); fall back to the
        // dataset's own omero color for channels beyond the palette.
        const color = CHANNEL_DEFAULT_COLORS[idx] ?? [r, g, b];

        // Prefer contrast values from tissue-set-manifest.json (manually tunable)
        // over the values baked into the OME-Zarr at prep time.
        // Match by label rather than index so a reordered zarr doesn't silently
        // apply the wrong contrast to the wrong channel.
        const mch = manifestChannels?.find((m: any) => m.label === ch.label);
        const win = mch?.window ?? ch.window;

        return {
          channel_number: idx,
          channel_name: ch.label || `Channel ${idx}`,
          color,
          active: ch.active ?? true,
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
