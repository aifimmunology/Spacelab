import { useEffect, useRef, useState } from 'react';

import type { DataSource } from '../config/types';
import { hasUmapCoordinates, umapUrl } from './dataLoaders';
import { hasSpatialDataUmap, resolveSpatialDataUmapUrl } from './spatialDataLoaders';

const dataSourceHasUmap = (rootUrl: string, uuid: string, source: DataSource) =>
  source.type === 'spatialData'
    ? hasSpatialDataUmap(rootUrl, uuid, source.elements).catch(() => false)
    : hasUmapCoordinates(rootUrl, uuid);

// 'pending' until the check resolves for the current tissue.
export const useUmapAvailable = (
  uuid: string | null,
  rootUrl: string,
  source: DataSource | null,
): 'pending' | 'yes' | 'no' => {
  const [result, setResult] = useState<{ uuid: string; available: boolean } | null>(null);

  useEffect(() => {
    if (!uuid || !source) return;
    let cancelled = false;
    dataSourceHasUmap(rootUrl, uuid, source).then((available) => {
      if (!cancelled) setResult({ uuid, available });
    });
    return () => {
      cancelled = true;
    };
  }, [uuid, rootUrl, source]);

  if (!source || !uuid || result?.uuid !== uuid) return 'pending';
  return result.available ? 'yes' : 'no';
};

export type UmapStatus = 'idle' | 'loading' | 'ready' | 'error';

const resolveUmapUrl = (rootUrl: string, uuid: string, source: DataSource) =>
  source.type === 'spatialData'
    ? resolveSpatialDataUmapUrl(rootUrl, uuid, source.elements)
    : Promise.resolve(umapUrl(rootUrl, uuid));

// Loads the embedding in the UMAP worker once the pane is open. Holds one
// dataset's array at a time (replaced on tissue switch) and ignores a load that
// resolves after the tissue changed.
export const useUmapCoordinates = (
  uuid: string | null,
  rootUrl: string,
  source: DataSource | null,
  worker: Worker | null,
  enabled: boolean,
) => {
  const [loaded, setLoaded] = useState<{
    uuid: string;
    coordinates: Float32Array | null;
  } | null>(null);
  const requestCounterRef = useRef(0);

  useEffect(() => {
    if (!enabled || !uuid || !source || !worker || loaded?.uuid === uuid) return;
    let cancelled = false;
    const requestId = ++requestCounterRef.current;

    const onMessage = (e: MessageEvent) => {
      const msg = e.data;
      if (msg.requestId !== requestId) return;
      if (msg.type === 'LOADED') {
        setLoaded({ uuid, coordinates: msg.coordinates });
      } else if (msg.type === 'LOAD_ERROR') {
        console.error(msg.message);
        setLoaded({ uuid, coordinates: null });
      }
    };
    worker.addEventListener('message', onMessage);

    resolveUmapUrl(rootUrl, uuid, source)
      .then((url) => {
        if (cancelled) return;
        if (!url) throw new Error('no UMAP coordinates found');
        worker.postMessage({ type: 'LOAD', requestId, url });
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled) setLoaded({ uuid, coordinates: null });
      });

    return () => {
      cancelled = true;
      worker.removeEventListener('message', onMessage);
    };
  }, [uuid, rootUrl, source, worker, enabled, loaded?.uuid]);

  const current = loaded?.uuid === uuid ? loaded : null;
  const status: UmapStatus =
    !enabled || !uuid ? 'idle' : !current ? 'loading' : current.coordinates ? 'ready' : 'error';
  return { coordinates: current?.coordinates ?? null, status };
};
