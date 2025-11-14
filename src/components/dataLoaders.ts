import { useEffect, useState, useMemo } from 'react';
import { openArray, openGroup} from 'zarr';
import { encodeCellIdToStr, downsamplePolygons } from '../utils/functions';
import { ROOT_URL } from '../config/constants';

import { loadOmeTiff } from '@hms-dbmi/viv';
import { MultiscaleImageLayer } from '@vivjs/layers';

import { DataSetInfo, DataSetTranscriptsInfo, TilelayerDimensions, transcriptsDropdownSelectionType } from '../config/types';
import { omeTiffScaleFactor, nObsCutoff, IMAGE_URL } from '../config/constants';
import { TRANSCRIPTS_ZARR_MAJOR_VERSION, TRANSCRIPTS_ZARR_MINOR_VERSION, 
        CELLS_ZARR_MAJOR_VERSION, CELLS_ZARR_MINOR_VERSION } from '../config/supportedXeniumVersions';

// @ts-ignore
import { File as H5File } from 'jsfive';

// get data set info from zarr attrs to display in (!) info tab
export const useDatssetInfo = () => {
  const [datasetInfo, setDatasetInfo] = useState<DataSetInfo>({major_version: 0, minor_version: 0, number_cells: 0, spatial_units: 'N/A'});
  const [datasetTranscriptsInfo, setDatasetTranscriptsInfo] = useState<DataSetTranscriptsInfo>({major_version: 0, minor_version: 0, name: '', number_genes: 0, number_rnas: 0, spatial_units: 'N/A'});
  const [datasetGenePanelInfo, setDatasetGenePanelInfo] = useState<any>(null);

  useEffect(() => {
    // get cells.zarr attrs 
    const fetchCellAttrs = async() => {
        const attrsGroup = await openGroup(`${ROOT_URL}/cells.zarr/`);
        const attrs = await attrsGroup.attrs.asObject();
        setDatasetInfo(attrs as DataSetInfo);
    }
    // const fetchTranscriptAttrs = async() => {
    //   const attrsGroup = await openGroup(`${ROOT_URL}/transcripts.zarr/`);
    //   const attrs =  await attrsGroup.attrs.asObject();
    //   setDatasetTranscriptsInfo(attrs as DataSetTranscriptsInfo);

    // }

    setDatasetTranscriptsInfo({ major_version: 4,
          minor_version: 5,
          name: 'test',
          number_genes: 100,
          number_rnas: 100,
          spatial_units: 'microns'})

    const fetchGenePanelInfo = async() => {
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

    // validate data versions (should minor version be validated too??? 10x says only major version changes will break things...)
    if (!CELLS_ZARR_MAJOR_VERSION.includes(datasetInfo.major_version) && datasetInfo.major_version !== 0) {
      throw new Error(`Unsupported cells.zarr major version ${datasetInfo.major_version}. Supported major versions: ${CELLS_ZARR_MAJOR_VERSION.join(', ')}`);
    }
    if (!TRANSCRIPTS_ZARR_MAJOR_VERSION.includes(datasetTranscriptsInfo.major_version) && datasetTranscriptsInfo.major_version !== 0) {
      throw new Error(`Unsupported transcripts.zarr major version ${datasetTranscriptsInfo.major_version}. Supported major versions: ${TRANSCRIPTS_ZARR_MAJOR_VERSION.join(', ')}`);
    }

    fetchCellAttrs();
    // fetchTranscriptAttrs();
    fetchGenePanelInfo();

    return () => {
    };
  }, []);
  return {datasetInfo, datasetTranscriptsInfo, datasetGenePanelInfo};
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
  const [polygonCoords, setPolygonCoords] = useState<any>(null);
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

        let arr = await z.get(null) as {data:Float32Array};


        // get polygon offset attrs -- length of each polygon in the flat vertex coordinate array
        const attrsGroup = await openGroup(`${ROOT_URL}/cell_info.zarr/`);
        const attrs = await attrsGroup.attrs.asObject();
        const polygonOffset = attrs['polygon_offset'];   

        
        // scale vertex coords to match ome-tiff and take only every other polygon
        const newArr = downsamplePolygons(arr.data, polygonOffset, omeTiffScaleFactor)



        // get obs keys to be plotted as polygon annotaitons, limiting them when too many unique values
        const obsGroups: string[] = attrs['obs_groups'] || [];
        const nUniqueObs: number[] = attrs['n_unique_obs'] || [];
        const obsKeysForPlottingAnnotations = obsGroups.filter(
          (_group, idx) => nUniqueObs[idx] <= nObsCutoff
        );

        
        if (isMounted) {
          // setPolygonCoords(polys);
          setPolygonCoords(newArr);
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
  }, [ROOT_URL]);

  return {obsKeysForPlottingAnnotations, polygonOffset, polygonCoords, loading, error };
};


export const useTranscriptPositions = (ROOT_URL: string, transcriptSelection: transcriptsDropdownSelectionType) => {
  const [transcriptPositions, setTranscriptPositions] = useState<Float32Array[]>([]);
  const [transcriptCountsUmap, setTranscriptCountsUmap] = useState<Int16Array>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let isMounted = true;
    setLoading(true);
    setError(undefined);

    const loadPositions = async () => {
      try {
        // ff no transcripts selected, return empty array
        if (transcriptSelection.length === 0) {
          if (isMounted) {
            setTranscriptPositions([]);
            setLoading(false);
          }
          return;
        }

        // load all selected transcripts in parallel
        const loadPromises = transcriptSelection.map(async (index) => {
          const z = await openArray({
            store: `${ROOT_URL}/transformed_transcripts.zarr/positions/${index.value}/`,
          });
          return await z.get(null);
        });

        const allArrays = await Promise.all(loadPromises);
        
        // flatten each array separately
        const flattenArray = (data: any): Float32Array => {
          const result: number[] = [];
          
          const flatten = (item: any) => {
            if (typeof item === 'number') {
              result.push(item);
            } else if (item && typeof item[Symbol.iterator] === 'function') {
              for (const subItem of item) {
                flatten(subItem);
              }
            }
          };
          
          flatten(data.data);
          return new Float32Array(result);
        };

        // create separate float32 arrays for each transcript
        const separateArrays: Float32Array[] = [];
        for (const arr of allArrays) {
          if (typeof arr === 'number') {
            console.error('Unexpected number result from zarr');
            separateArrays.push(new Float32Array(0));
            continue;
          }
          let flatArr = flattenArray(arr)
          for (let i = 0; i < flatArr.length; i++) {
            flatArr[i] *= omeTiffScaleFactor;
          }
          separateArrays.push(flatArr);
        }

        // counts for umap
        const vz = await openArray({
          store: `${ROOT_URL}/cell_info.zarr/X/`
        });
        const gene_index = transcriptSelection[0].value;
        const counts = await vz.get([null, gene_index]);

        if (isMounted) {
          setTranscriptPositions(separateArrays); //@ts-ignore
          setTranscriptCountsUmap(counts.data);
        }
      } catch (err) {
        console.error('Error loading transcript positions:', err);
        if (isMounted) {
          setError('Failed to load transcript positions');
          setTranscriptPositions([]);
          setTranscriptCountsUmap(new Int16Array);
        }
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    };

    loadPositions();

    return () => {
      isMounted = false;
    };
  }, [ROOT_URL, transcriptSelection]);

  return { transcriptPositions, transcriptCountsUmap, loading, error };
};


export const useH5adData = (ROOT_URL: string) => {
  const [h5adData, setH5adData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let isMounted = true;

    const loadH5ad = async () => {
      try {
        const response = await fetch(`${ROOT_URL}/xenium_TIS02790-001_adata_scvi_cellcharter.h5ad`);
        const buffer = await response.arrayBuffer();

        const f = new H5File(buffer);

        const cellIdDataset = f.get('obs/cell_id');

        const cellIdsRaw = cellIdDataset?.value;
        const cellIds = Array.from(cellIdsRaw, x => String(x));

        if (isMounted) {
          setH5adData(cellIds);
        }
      } catch (err) {
        console.error('Failed to load H5AD:', err);
        if (isMounted) {
          setError('Failed to load .h5ad — check CORS, path, and file format');
        }
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    };

    loadH5ad();
    return () => {
      isMounted = false;
    };
  }, [ROOT_URL]);

  return { h5adData, loading, error };
};

// New hook for Viv MultiscaleImageLayer
export const useVivImage = () => {
  const [pixelSource, setPixelSource] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let mounted = true;
    
    const loadImage = async () => {
      try {
        const result = await loadOmeTiff(IMAGE_URL);
        if (mounted) {
          
          // Extract the data array from the result
          if (result?.data && Array.isArray(result.data) && result.data.length > 0) {
            setPixelSource(result.data);
          } else {
            throw new Error("Invalid loader structure: expected result.data to be a non-empty array");
          }
        }
      } catch (err) {
        console.error("Failed to load OME-TIFF:", err);
        if (mounted) {
          const errorMessage = err instanceof Error ? err.message : 'Unknown error';
          if (errorMessage.includes('compression method identifier')) {
            setError(`Unsupported TIFF compression. Please convert your TIFF file using: gdal_translate -co COMPRESS=NONE input.tif output.tif`);
          } else {
            setError(`Failed to load OME-TIFF image: ${errorMessage}`);
          }
        }
      } finally {
        if (mounted) {
          setLoading(false);
        }
      }
    };

    loadImage();
    
    return () => {
      mounted = false;
    };
  }, []);

  const vivLayer = useMemo(() => {
    
    if (!pixelSource || !Array.isArray(pixelSource) || pixelSource.length === 0) {
      return null;
    }

    try {
      return new MultiscaleImageLayer({
        id: "ome-tiff-layer",
        loader: pixelSource,
        opacity: 1.0,
        // viewportId: VIEW_ID,
        contrastLimits: [[0, 65535]],
        dtype: "Uint16",
        channelsVisible: [true, false, false],
        selections: [{ t: 0, z: 0, c: 0 }],
        onTileError: (error: any) => {
          console.warn("Tile loading error (likely compression issue):", error);
          // You could set a state here to show a user-friendly message
        }
      });
    } catch (err) {
      console.error("Failed to create MultiscaleImageLayer:", err);
      return null;
    }
  }, [pixelSource]);

  return { pixelSource, vivLayer, loading, error };
};



// get umap coordinates
export const useUmapCoords = (ROOT_URL: string,) => {
  const [umapCoords, setUmapCoords] = useState<Float32Array>();
  const [umapStats, setUmapStats] = useState<{xMin: number,xMax: number,xAvg: number,yMin: number,yMax: number,yAvg: number}>();;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let isMounted = true;

    const loadZarr = async () => {
      try {
        // read umap coords, flatten, compute stats for view state. Use avg to avoid sort. 
          const z = await openArray({
            store: `${ROOT_URL}/cell_info.zarr/obsm/X_umap/`
          });

          const arr = (await z.get(null)) as { data: Float32Array[][] };
          const n = arr.data.length;

          let xSum = 0, ySum = 0;
          let xMin = Infinity, xMax = -Infinity;
          let yMin = Infinity, yMax = -Infinity;

          const flat = new Float32Array(n * 2);
          let idx = 0;

          for (let i = 0; i < n; i++) {
            const data = arr.data[i] as Float32Array[];
            const x = data[0] as unknown as number;
            const y = data[1] as unknown as number;

            xSum += x;
            ySum += y;

            if (x < xMin) xMin = x;
            if (x > xMax) xMax = x;
            if (y < yMin) yMin = y;
            if (y > yMax) yMax = y;

            // flatten
            flat[idx++] = x;
            flat[idx++] = y;
          }

          const xAvg = xSum / n;
          const yAvg = ySum / n;

        
        if (isMounted) {
          // setPolygonCoords(polys);
          setUmapCoords(flat);
          setUmapStats({
              xMin: xMin,
              xMax: xMax,
              xAvg: xAvg,
              yMin: yMin,
              yMax: yMax,
              yAvg: yAvg
          })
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
  }, [ROOT_URL]);

  return {umapCoords, umapStats, loading, error};
}