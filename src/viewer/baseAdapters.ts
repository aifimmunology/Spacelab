import { useCallback, useMemo, useState } from 'react';

import { boundedSearch, resolveUniqueName, ViewerInvariantError } from './invariants';
import type {
  GalleryViewerSnapshot,
  LayersViewerSnapshot,
  ViewerAction,
  ViewerLayerName,
  ViewerSliceAdapter,
} from './types';

type MetadataValue = string | string[];
export type ViewerTissueManifest = Record<
  string,
  {
    majorLabel?: string;
    tissueID?: string;
    filterableMetadata?: Record<string, MetadataValue>;
  }
>;

const MAX_GALLERY_DATASETS = 200;

const metadataValues = (value: MetadataValue | undefined): readonly string[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];

export interface GalleryAdapterResult {
  activeFilters: Readonly<Record<string, string>>;
  setActiveFilters: (filters: Record<string, string>) => void;
  adapter: ViewerSliceAdapter<GalleryViewerSnapshot>;
}

export function useGalleryViewerAdapter(
  manifest: ViewerTissueManifest | null,
  status: GalleryViewerSnapshot['status'],
  selectDataset: (uuid: string | null) => void,
): GalleryAdapterResult {
  const [activeFilters, setActiveFiltersState] = useState<Record<string, string>>({});
  const setActiveFilters = useCallback(
    (filters: Record<string, string>) => setActiveFiltersState(filters),
    [],
  );

  const allFilterOptions = useMemo(() => {
    const sets: Record<string, Set<string>> = {};
    if (manifest) {
      Object.values(manifest).forEach((tissue) => {
        Object.entries(tissue.filterableMetadata ?? {}).forEach(([key, raw]) => {
          const values = metadataValues(raw).filter((value) => value && value !== 'Unknown');
          if (values.length === 0) return;
          const set = sets[key] ?? new Set<string>();
          values.forEach((value) => {
            set.add(value);
          });
          sets[key] = set;
        });
      });
    }
    const result: Record<string, readonly string[]> = {};
    Object.keys(sets)
      .sort()
      .forEach((key) => {
        result[key] = Array.from(sets[key]).sort();
      });
    return result;
  }, [manifest]);

  const filterOptions = useMemo(() => {
    const bounded: Record<string, readonly string[]> = {};
    Object.keys(allFilterOptions)
      .slice(0, 50)
      .forEach((key) => {
        bounded[key] = allFilterOptions[key].slice(0, 50);
      });
    return bounded;
  }, [allFilterOptions]);

  const visibleDatasetCount = useMemo(() => {
    if (!manifest) return 0;
    return Object.values(manifest).filter((tissue) =>
      Object.entries(activeFilters).every(([key, expected]) =>
        metadataValues(tissue.filterableMetadata?.[key]).includes(expected),
      ),
    ).length;
  }, [activeFilters, manifest]);

  const datasetSummaries = useMemo(
    () =>
      Object.entries(manifest ?? {})
        .slice(0, MAX_GALLERY_DATASETS)
        .map(([uuid, tissue]) => ({
          uuid,
          label: (tissue.majorLabel || tissue.tissueID || uuid).slice(0, 1_000),
        })),
    [manifest],
  );

  const snapshot = useMemo<GalleryViewerSnapshot>(
    () => ({
      status,
      datasetCount: manifest ? Object.keys(manifest).length : 0,
      visibleDatasetCount,
      datasets: datasetSummaries,
      datasetsTruncated: (manifest ? Object.keys(manifest).length : 0) > datasetSummaries.length,
      activeFilters,
      filterOptions,
      filterOptionsTruncated:
        Object.keys(allFilterOptions).length > Object.keys(filterOptions).length ||
        Object.entries(filterOptions).some(
          ([key, values]) => values.length < allFilterOptions[key].length,
        ),
    }),
    [
      activeFilters,
      allFilterOptions,
      datasetSummaries,
      filterOptions,
      manifest,
      status,
      visibleDatasetCount,
    ],
  );

  const adapter = useMemo<ViewerSliceAdapter<GalleryViewerSnapshot>>(() => {
    const datasets = manifest ? Object.keys(manifest) : [];
    const accepts = (action: ViewerAction) =>
      action.type === 'dataset.select' || action.type === 'gallery.set_filters';
    const nextFilters = (action: Extract<ViewerAction, { type: 'gallery.set_filters' }>) =>
      action.mode === 'merge' ? { ...activeFilters, ...action.filters } : action.filters;
    const validateFilters = (filters: Record<string, string>) => {
      Object.entries(filters).forEach(([key, value]) => {
        const options = allFilterOptions[key];
        if (!options)
          throw new ViewerInvariantError('unknown_filter', `Filter “${key}” is not available.`);
        resolveUniqueName(value, options, `Filter value for ${key}`);
      });
    };
    return {
      snapshot,
      revisionKey: JSON.stringify([activeFilters, status, datasets]),
      accepts,
      wouldChange(action) {
        if (action.type === 'dataset.select') {
          resolveUniqueName(action.datasetUuid, datasets, 'Dataset');
          return true;
        }
        if (action.type !== 'gallery.set_filters') return false;
        const next = nextFilters(action);
        validateFilters(next);
        return JSON.stringify(next) !== JSON.stringify(activeFilters);
      },
      apply(action) {
        if (action.type === 'dataset.select') {
          const resolved = resolveUniqueName(action.datasetUuid, datasets, 'Dataset');
          selectDataset(resolved);
          return { changed: true };
        }
        if (action.type !== 'gallery.set_filters') return { changed: false };
        const before = activeFilters;
        const next = nextFilters(action);
        validateFilters(next);
        setActiveFiltersState(next);
        return { changed: true, undo: () => setActiveFiltersState(before) };
      },
      searchCapabilities(query) {
        return query.kind === 'datasets'
          ? boundedSearch('datasets', datasets, query.query, query.limit)
          : null;
      },
    };
  }, [activeFilters, allFilterOptions, manifest, selectDataset, snapshot, status]);

  return useMemo(
    () => ({ activeFilters, setActiveFilters, adapter }),
    [activeFilters, adapter, setActiveFilters],
  );
}

export function useLayerVisibilityViewerAdapter(
  visibility: Record<string, boolean>,
  setVisibility: (layer: ViewerLayerName, visible: boolean) => void,
): ViewerSliceAdapter<LayersViewerSnapshot> {
  const normalized = useMemo<Record<ViewerLayerName, boolean>>(
    () => ({
      tissue: visibility.tissue !== false,
      cells: visibility.cells !== false,
      transcripts: visibility.transcripts !== false,
    }),
    [visibility.cells, visibility.tissue, visibility.transcripts],
  );
  const snapshot = useMemo<LayersViewerSnapshot>(() => ({ visibility: normalized }), [normalized]);

  return useMemo(
    () => ({
      snapshot,
      revisionKey: JSON.stringify(normalized),
      accepts: (action: ViewerAction) => action.type === 'layers.set_visibility',
      wouldChange(action: ViewerAction) {
        if (action.type !== 'layers.set_visibility') return false;
        return Object.entries(action.visibility).some(
          ([layer, value]) => normalized[layer as ViewerLayerName] !== value,
        );
      },
      apply(action: ViewerAction) {
        if (action.type !== 'layers.set_visibility') return { changed: false };
        const changed = Object.entries(action.visibility).filter(
          ([layer, value]) => normalized[layer as ViewerLayerName] !== value,
        ) as [ViewerLayerName, boolean][];
        changed.forEach(([layer, value]) => {
          setVisibility(layer, value);
        });
        return {
          changed: changed.length > 0,
          undo: () =>
            changed.forEach(([layer]) => {
              setVisibility(layer, normalized[layer]);
            }),
        };
      },
    }),
    [normalized, setVisibility, snapshot],
  );
}
