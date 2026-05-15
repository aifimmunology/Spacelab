import { useEffect, useState, useRef, } from 'react';
import { openArray, openGroup } from 'zarr';
import { ROOT_URL } from '../config/constants';

import {
  DataSetInfo, DataSetTranscriptsInfo, TilelayerDimensions, TranscriptsDropdownSelectionType,
  TiffConfig, TranscriptsData, DatasetConfig, OmeTiffDataType
} from '../config/types';
import { omeTiffScaleFactor, nObsCutoff, DefaultTiffConfig } from '../config/constants';
import {
  TRANSCRIPTS_ZARR_MAJOR_VERSION, TRANSCRIPTS_ZARR_MINOR_VERSION,
  CELLS_ZARR_MAJOR_VERSION, CELLS_ZARR_MINOR_VERSION
} from '../config/supportedXeniumVersions';

export const useDatssetInfo = (uuid: string | null) => {
  const [datasetInfo, setDatasetInfo] = useState<DataSetInfo>({ major_version: 0, minor_version: 0, number_cells: 0, spatial_units: 'N/A' });
  const [datasetTranscriptsInfo, setDatasetTranscriptsInfo] = useState<DataSetTranscriptsInfo>({ major_version: 0, minor_version: 0, name: '', number_genes: 0, number_rnas: 0, spatial_units: 'N/A' });
  const [datasetGenePanelInfo, setDatasetGenePanelInfo] = useState<Record<string, string | number>>({});
  const [datasetConfig, setDatasetConfig] = useState<DatasetConfig>({ app_title: 'Spatial Transcriptomics Viewer', study_overview: '', authors: [], citation: "", citation_link: "", description: '', additional_links: [], contact_email: '', segmentation_method: '' });

  useEffect(() => {
    if (!uuid) return;

    // get cells.zarr attrs 
    const fetchCellAttrs = async () => {
      const attrsGroup = await openGroup(`${ROOT_URL}/${uuid}_cell_info.zarr/`);
      const attrs = await attrsGroup.attrs.asObject();
      setDatasetInfo(attrs as DataSetInfo);
    }
    const fetchTranscriptAttrs = async () => {
      const attrsGroup = await openGroup(`${ROOT_URL}/${uuid}_transformed_transcripts.zarr/`);
      const attrs = await attrsGroup.attrs.asObject();
      setDatasetTranscriptsInfo(attrs as DataSetTranscriptsInfo);
    }

    const fetchGenePanelInfo = async () => {
      const response = await fetch(`${ROOT_URL}/${uuid}_gene_panel.json`);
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
        const response = await fetch(`${ROOT_URL}/${uuid}_dataset_config.json`);
        if (response.ok) {
          const config = await response.json();
          setDatasetConfig(config);
        } else {
          console.warn(`Remote ${uuid}_dataset_config.json not found, attempting fallback to local...`);
          try {
            const localResponse = await fetch(`${uuid}_dataset_config.json`);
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

    fetchCellAttrs().then(() => {
      // validate data versions
      if (!CELLS_ZARR_MAJOR_VERSION.includes(datasetInfo.major_version) && datasetInfo.major_version !== 0) {
        console.warn(`Unsupported cells.zarr major version ${datasetInfo.major_version}. Supported major versions: ${CELLS_ZARR_MAJOR_VERSION.join(', ')}`);
      }
    });

    fetchTranscriptAttrs().then(() => {
      if (!TRANSCRIPTS_ZARR_MAJOR_VERSION.includes(datasetTranscriptsInfo.major_version) && datasetTranscriptsInfo.major_version !== 0) {
        console.warn(`Unsupported transcripts.zarr major version ${datasetTranscriptsInfo.major_version}. Supported major versions: ${TRANSCRIPTS_ZARR_MAJOR_VERSION.join(', ')}`);
      }
    });

    fetchGenePanelInfo();
    fetchDatasetConfig();

  }, [uuid]);

  return { datasetInfo, datasetTranscriptsInfo, datasetGenePanelInfo, datasetConfig };
}

export const useDZIMetadata = (uuid: string | null) => {
  const [dimensions, setDimensions] = useState<TilelayerDimensions>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!uuid) return;
    let isMounted = true;

    const fetchMetadata = async () => {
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

    return () => { isMounted = false; };
  }, [uuid]);

  return { dimensions, loading, error };
};

export const usePolygonData = (ROOT_URL: string, uuid: string | null) => {
  const [obsKeysForPlottingAnnotations, setObsKeysForPlottingAnnotations] = useState<string[]>([]);
  const [polygonOffset, setPolygonOffset] = useState<number>(0);
  const [polygonCoords, setPolygonCoords] = useState<Float32Array>(new Float32Array());

  const [loading, setLoading] = useState(false); // start false so welcome screen doesn't get stuck
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!uuid) return;

    let isMounted = true;
    setLoading(true);

    const loadZarr = async () => {
      try {
        const z = await openArray({
          store: `${ROOT_URL}/${uuid}_cell_info.zarr/uns/polygon_vertices/`
        });

        let arr = await z.get(null) as { data: Float32Array };

        const rawData = arr.data;
        for (let i = 0; i < rawData.length; i++) {
          rawData[i] = rawData[i] * omeTiffScaleFactor;
        }

        const attrsGroup = await openGroup(`${ROOT_URL}/${uuid}_cell_info.zarr/`);
        const attrs = await attrsGroup.attrs.asObject();
        const polygonOffset = attrs['polygon_offset'];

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
  }, [ROOT_URL, uuid]);

  return { obsKeysForPlottingAnnotations, polygonOffset, polygonCoords, loading, error };
};

export const useTranscriptsData = (
  ROOT_URL: string,
  transcriptSelection: TranscriptsDropdownSelectionType,
  transcriptQualityScoreThreshold: number,
  maxPointsPerTranscript: number,
  omeTiffScaleFactor: number,
  uuid: string | null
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
      type: 'module'
    });
    workerRef.current = worker;

    worker.onmessage = (event) => {
      const { type, payload } = event.data;

      if (type === 'SUCCESS') {
        setTranscriptsData((prev) => ({ ...prev, ...payload }));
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
  }, [ROOT_URL, transcriptQualityScoreThreshold, maxPointsPerTranscript, omeTiffScaleFactor, uuid]);


  // fetching logic (diffing)
  useEffect(() => {
    if (!workerRef.current || !uuid) return;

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

    const itemsToFetch = transcriptSelection.filter(item => {
      const isAlreadyLoaded = !!transcriptsData[item.label];
      const isBeingFetched = pendingFetchesRef.current.has(item.label);
      return !isAlreadyLoaded && !isBeingFetched;
    });

    if (itemsToFetch.length > 0) {
      setLoading(true);
      itemsToFetch.forEach(item => pendingFetchesRef.current.add(item.label));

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
    uuid
  ]);

  return { transcriptsData, loading, error };
};


// Fallback colors just in case a channel lacks a color tag
const DEFAULT_COLORS: [number, number, number][] = [
  [0, 26, 255],   // DAPI / Blue
  [7, 245, 59],   // FITC / Green
  [252, 3, 198],  // TRITC / Magenta
  [255, 255, 0],  // Yellow
  [0, 255, 255],  // Cyan
  [255, 0, 255]   // Magenta
];

export const useOMETiffConfig = (loader: OmeTiffDataType | null) => {
  const [tiffMetadata, setTiffMetadata] = useState<TiffConfig | undefined>();

  useEffect(() => {
    // Wait until Viv successfully parses the native OME-TIFF headers
    if (!loader || !loader.metadata || !loader.metadata.Pixels) return;

    try {
      // 1. Attempt to parse custom metadata injected by prep_xenium_data.py
      if (loader.metadata.Description) {
        try {
          const embeddedConfig = JSON.parse(loader.metadata.Description);
          if (embeddedConfig && embeddedConfig.channels) {
            // Update max to be 50% more than defaultUpper for embedded config
            embeddedConfig.channels.forEach((ch: any) => {
              if (ch.contrast && ch.contrast.defaultUpper) {
                ch.contrast.max = ch.contrast.defaultUpper * 1.5;
              }
            });
            console.log("Successfully mapped embedded OME-TIFF metadata to config:", embeddedConfig);
            setTiffMetadata(embeddedConfig);
            return;
          }
        } catch (err) {
          console.warn('No valid JSON found in Description tag, falling back to parsed pixels.');
        }
      }

      const pixels = loader.metadata.Pixels;

      // 2. Extract physical pixel size
      const physical_size_x = pixels.PhysicalSizeX || 1.0;

      // 3. Map Viv's parsed Channels into your App's config format
      const channels = pixels.Channels || [];
      const parsedChannels = channels.map((ch: any, idx: number) => {

        // Extract Name (Fallback to 'Channel N' if missing)
        const name = ch.Name || `Channel ${idx}`;

        // Extract Color (Viv returns RGBA like [255, 0, 0, 255], we just need RGB)
        let color: [number, number, number];
        if (ch.Color && ch.Color.length >= 3) {
          color = [ch.Color[0], ch.Color[1], ch.Color[2]];
        } else {
          color = DEFAULT_COLORS[idx % DEFAULT_COLORS.length];
        }

        // Standard 16-bit OME-TIFF defaults for contrast
        // You can adjust these if your images generally run darker or brighter
        const defaultUpper = 7000;
        return {
          channel_number: idx,
          channel_name: name,
          color: color,
          contrast: {
            min: 1,
            max: defaultUpper * 1.5,
            defaultLower: 1,
            defaultUpper: defaultUpper
          }
        };
      });

      const config: TiffConfig = {
        physical_size_x,
        channels: parsedChannels
      };

      console.log("Successfully mapped native OME-TIFF metadata to config:", config);
      setTiffMetadata(config);

    } catch (err) {
      console.error('Error parsing native TIFF metadata:', err);
    }
  }, [loader]);

  return { omeTiffConfig: tiffMetadata };
};