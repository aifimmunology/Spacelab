import { useEffect, useState, useRef, } from 'react';
import { openArray, openGroup } from 'zarr';
import { ROOT_URL } from '../config/constants';


import { DataSetInfo, DataSetTranscriptsInfo, TilelayerDimensions, TranscriptsDropdownSelectionType, 
  TiffConfig, TranscriptsData, DatasetConfig } from '../config/types';
import { omeTiffScaleFactor, nObsCutoff, DefaultTiffConfig} from '../config/constants';
import {
  TRANSCRIPTS_ZARR_MAJOR_VERSION, TRANSCRIPTS_ZARR_MINOR_VERSION,
  CELLS_ZARR_MAJOR_VERSION, CELLS_ZARR_MINOR_VERSION
} from '../config/supportedXeniumVersions';

// import { GridDims } from '../types/transcripts';

// import { File as H5File } from 'jsfive';


// get data set info from zarr attrs to display in (!) info tab
export const useDatssetInfo = () => {
  const [datasetInfo, setDatasetInfo] = useState<DataSetInfo>({ major_version: 0, minor_version: 0, number_cells: 0, spatial_units: 'N/A' });
  const [datasetTranscriptsInfo, setDatasetTranscriptsInfo] = useState<DataSetTranscriptsInfo>({ major_version: 0, minor_version: 0, name: '', number_genes: 0, number_rnas: 0, spatial_units: 'N/A' });
  const [datasetGenePanelInfo, setDatasetGenePanelInfo] = useState<Record<string, string | number>>({});
  const [datasetConfig, setDatasetConfig] = useState<DatasetConfig>({ app_title: 'Spatial Transcriptomics Viewer', study_overview: '', authors: [], citation: "", citation_link: "", description: '', additional_links: [], contact_email: '', segmentation_method: '' });

  useEffect(() => {
    // get cells.zarr attrs 
    const fetchCellAttrs = async () => {
      const attrsGroup = await openGroup(`${ROOT_URL}/cell_info.zarr/`);
      const attrs = await attrsGroup.attrs.asObject();
      setDatasetInfo(attrs as DataSetInfo);
    }
    const fetchTranscriptAttrs = async () => {
      const attrsGroup = await openGroup(`${ROOT_URL}/transformed_transcripts.zarr/`);
      const attrs = await attrsGroup.attrs.asObject();
      setDatasetTranscriptsInfo(attrs as DataSetTranscriptsInfo);

    }

    const fetchGenePanelInfo = async () => {
      const response = await fetch(`${ROOT_URL}/gene_panel.json`);
      const data = await response.json();
      const panelInfo = {
        'Species': data.payload.panel.species,
        'Tissue': data.payload.panel.tissue,
        'Chemistry': `Xenium ${data.payload.chemistry.version}`,
        'Panel size': data.payload.panel.num_gene_targets,
      }
      setDatasetGenePanelInfo(panelInfo);

    }

    const fetchDatasetConfig = async () => {
      try {
        const response = await fetch(`${ROOT_URL}/dataset_config.json`);
        if (response.ok) {
          const config = await response.json();
          setDatasetConfig(config);
        } else {
          console.warn('Remote dataset_config.json not found, attempting fallback to local...');
          try {
            const localResponse = await fetch('dataset_config.json');
            if (localResponse.ok) {
              const localConfig = await localResponse.json();
              setDatasetConfig(localConfig);
            } else {
              console.warn('Local dataset_config.json not found either.');
            }
          } catch (localError) {
            console.warn('Failed to load local dataset_config.json:', localError);
          }
        }
      } catch (error) {
        console.warn('Failed to load remote dataset_config.json:', error);
      }
    };

    // validate data versions (should minor version be validated too??? 10x says only major version changes will break things...)
    if (!CELLS_ZARR_MAJOR_VERSION.includes(datasetInfo.major_version) && datasetInfo.major_version !== 0) {
      throw new Error(`Unsupported cells.zarr major version ${datasetInfo.major_version}. Supported major versions: ${CELLS_ZARR_MAJOR_VERSION.join(', ')}`);
    }
    if (!TRANSCRIPTS_ZARR_MAJOR_VERSION.includes(datasetTranscriptsInfo.major_version) && datasetTranscriptsInfo.major_version !== 0) {
      throw new Error(`Unsupported transcripts.zarr major version ${datasetTranscriptsInfo.major_version}. Supported major versions: ${TRANSCRIPTS_ZARR_MAJOR_VERSION.join(', ')}`);
    }

    fetchCellAttrs();
    fetchTranscriptAttrs();
    fetchGenePanelInfo();
    fetchDatasetConfig();

    return () => {
    };
  }, []);
  return { datasetInfo, datasetTranscriptsInfo, datasetGenePanelInfo, datasetConfig };
}


export const useDZIMetadata = () => {
  const [dimensions, setDimensions] = useState<TilelayerDimensions>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let isMounted = true;

    const fetchMetadata = async () => {
      try {
        const dziSource = `${ROOT_URL}/morphology_focus_0000.dzi`;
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

        // const scaler = 1.1765 // this is for 1.5 mil ln
        const scaler = 2.3529; // 300k ln
        //const size = 4.706; // this is for colon // <<<< adjusting tiles in this way may have a performance impact? 

        // neet to get number of cells to calcultate scale of image
        // const group = await openGroup(`${ROOT_URL}/cells.zarr/` as any);
        // const attrs = await group.attrs.asObject();
        // let numCells: number;
        // if ('number_cells' in attrs) {
        //   numCells = attrs.number_cells;
        // } else { numCells = 300000; }
        // const scaler = Math.sqrt(1854100/numCells);
        // console.log('numCells', numCells);
        // console.log('scaler', scaler);
        // let scaler = 0.2125; // default to 1, can be adjusted later if needed

        if (isMounted) {
          setDimensions({
            height: Number(sizeNode.getAttribute('Height')) / scaler,
            width: Number(sizeNode.getAttribute('Width')) / scaler,
            tileSize: Number(imageNode.getAttribute('TileSize')) / scaler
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

    // fetchMetadata();

    return () => {
      isMounted = false;
    };
  }, []);

  return { dimensions, loading, error };
};


export const usePolygonData = (ROOT_URL: string) => {
  const [obsKeysForPlottingAnnotations, setObsKeysForPlottingAnnotations] = useState<string[]>([]);
  const [polygonOffset, setPolygonOffset] = useState<number>(0);
  const [polygonCoords, setPolygonCoords] = useState<Float32Array>(new Float32Array());

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let isMounted = true;

    const loadZarr = async () => {
      try {
        // read ploygon coordinates from Zarr store
        const z = await openArray({
          store: `${ROOT_URL}/cell_info.zarr/uns/polygon_vertices/`
        });

        let arr = await z.get(null) as { data: Float32Array };

        // scale vertex coords to match ome-tiff
        const rawData = arr.data;
        for (let i = 0; i < rawData.length; i++) {
          rawData[i] = rawData[i] * omeTiffScaleFactor;
        }

        // get polygon offset attrs -- length of each polygon in the flat vertex coordinate array
        const attrsGroup = await openGroup(`${ROOT_URL}/cell_info.zarr/`);
        const attrs = await attrsGroup.attrs.asObject();
        const polygonOffset = attrs['polygon_offset'];

        // get obs keys to be plotted as polygon annotaitons, limiting them when too many unique values
        const obsGroups: string[] = attrs['obs_groups'] || [];
        const nUniqueObs: number[] = attrs['n_unique_obs'] || [];
        const obsKeysForPlottingAnnotations = obsGroups.filter(
          (_group, idx) => nUniqueObs[idx] <= nObsCutoff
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

    return () => { isMounted = false; };
  }, [ROOT_URL]);

  return { obsKeysForPlottingAnnotations, polygonOffset, polygonCoords, loading, error };
};



// Assumes you are using a bundler like Vite/Webpack that supports this syntax
// If using Create React App, you might need: new Worker(new URL('./transcripts.worker.ts', import.meta.url));
// NOTE will need to update for Vite:
// import TranscriptsWorker from './transcripts.worker?worker'; 
export const useTranscriptsData = (
  ROOT_URL: string,
  transcriptSelection: TranscriptsDropdownSelectionType,
  transcriptQualityScoreThreshold: number,
  maxPointsPerTranscript: number,
  omeTiffScaleFactor: number,
) => {
  const [transcriptsData, setTranscriptsData] = useState<TranscriptsData>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  const workerRef = useRef<Worker | null>(null);
  const pendingFetchesRef = useRef<Set<string>>(new Set());

  // worker Lifecycle & Cache Reset
  // if global settings change (like omeTiffScaleFactor), we must recreate the worker AND clear data.
  useEffect(() => {
    setTranscriptsData({});
    pendingFetchesRef.current.clear();

    const worker = new Worker(new URL('./../workers/transcripts.worker.ts', import.meta.url), {
      type: 'module'
    });
    workerRef.current = worker;

    worker.onmessage = (event) => {
      const { type, payload } = event.data;

      if (type === 'SUCCESS') {
        setTranscriptsData((prev) => ({ ...prev, ...payload }));

        // remove fetched items from pending list
        Object.keys(payload).forEach(key => pendingFetchesRef.current.delete(key));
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
  }, [ROOT_URL, transcriptQualityScoreThreshold, maxPointsPerTranscript, omeTiffScaleFactor]);


  // fetching logic (diffing)
  useEffect(() => {
    if (!workerRef.current) return;

    // remove deselected items from state to save memory
    const currentSelectionLabels = new Set(transcriptSelection.map(s => s.label));

    setTranscriptsData(prevData => {
      const nextData = { ...prevData };
      let hasChanges = false;
      Object.keys(nextData).forEach(key => {
        if (!currentSelectionLabels.has(key)) {
          delete nextData[key];
          hasChanges = true;
        }
      });
      return hasChanges ? nextData : prevData;
    });

    // B. Fetch: Identify items that are selected BUT not in data AND not currently being fetched
    const itemsToFetch = transcriptSelection.filter(item => {
      const isAlreadyLoaded = !!transcriptsData[item.label];
      const isBeingFetched = pendingFetchesRef.current.has(item.label);

      // If data is missing (or cleared by Effect 1), this will now be true
      return !isAlreadyLoaded && !isBeingFetched;
    });

    if (itemsToFetch.length > 0) {
      setLoading(true);
      itemsToFetch.forEach(item => pendingFetchesRef.current.add(item.label));

      workerRef.current.postMessage({
        ROOT_URL,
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
    omeTiffScaleFactor
  ]);

  return { transcriptsData, loading, error };
};



export const useOMETiffConfig = (ROOT_URL: string) => {
  const [tiffMetadata, setTiffMetadata] = useState<TiffConfig>();
  useEffect(() => {
    const fetchTiffConfig = async () => {
      try {
        const response = await fetch(`${ROOT_URL}/tiff_config.json`);
        if (!response.ok) {
          throw new Error(`Failed to fetch TIFF config: ${response.statusText}`);
        }
        const config = await response.json() as TiffConfig;
        setTiffMetadata(config as TiffConfig);
      } catch (err) {
        console.error('Error fetching TIFF config:', err);
        // default to default
        setTiffMetadata(DefaultTiffConfig);
      }
    };

    fetchTiffConfig();
  }, [ROOT_URL]);
  return { omeTiffConfig: tiffMetadata };
}

// /**
//  * Generate dimensions for transcript density heatmap tiles.
//  */
// export async function generateTranscriptDensityGrid(
//   dataDir: string,
//   gridSize: number
// ): Promise<GridDims> {

//   // Open the group to access attributes
//   const z = await openGroup(`${dataDir}/transcripts.zarr/density/gene/`);
//   const attrs = await z.attrs.asObject();

//   // tiles are 10um x 10um so this won't change (as per Python comments)
//   const gridSizeMultiplier = gridSize / 10;

//   // get dims and origin from attrs
//   // Note: We cast to Number to ensure safety, assuming valid Zarr attrs
//   const n_cols = Math.floor((attrs['cols'] as number) / gridSizeMultiplier);
//   const n_rows = Math.floor((attrs['rows'] as number) / gridSizeMultiplier);
//   const grid_size_x = gridSize;
//   const grid_size_y = gridSize;

//   const origin = attrs['origin'] as { x: number, y: number };
//   const origin_x = origin.x;
//   const origin_y = origin.y;

//   return {
//     nCols: n_cols, nRows: n_rows,
//     originX: origin_x, originY: origin_y,
//     gridSizeX: grid_size_x, gridSizeY: grid_size_y,
//     gridSizeMultiplier: gridSizeMultiplier
//   };
// }


// not currently needed, but hang on to it for now since it works
// export const useH5adData = (ROOT_URL: string) => {
//   const [h5adData, setH5adData] = useState<any>(null);
//   const [loading, setLoading] = useState(true);
//   const [error, setError] = useState<string>();

//   useEffect(() => {
//     let isMounted = true;

//     const loadH5ad = async () => {
//       try {
//         const response = await fetch(`${ROOT_URL}/xenium_TIS02790-001_adata_scvi_cellcharter.h5ad`);
//         const buffer = await response.arrayBuffer();

//         const f = new H5File(buffer);

//         const cellIdDataset = f.get('obs/cell_id');

//         const cellIdsRaw = cellIdDataset?.value;
//         const cellIds = Array.from(cellIdsRaw, x => String(x));

//         if (isMounted) {
//           setH5adData(cellIds);
//         }
//       } catch (err) {
//         console.error('Failed to load H5AD:', err);
//         if (isMounted) {
//           setError('Failed to load .h5ad — check CORS, path, and file format');
//         }
//       } finally {
//         if (isMounted) {
//           setLoading(false);
//         }
//       }
//     };

//     loadH5ad();
//     return () => {
//       isMounted = false;
//     };
//   }, [ROOT_URL]);

//   return { h5adData, loading, error };
// };
