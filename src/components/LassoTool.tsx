import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PolygonLayer } from '@deck.gl/layers';

import LassoMenu from '../ui/LassoMenu';

interface LassoSelection {
  uuid: string;
  // Flat world-space [x, y, ...] ring, as drawn.
  ring: number[];
  // Ascending cell indices (obs-table order); null while the worker computes them.
  indices: Uint32Array | null;
  error: string | null;
}

interface UseLassoToolArgs {
  // The lasso panel is open (and the UI visible): drawing is armed.
  open: boolean;
  uuid: string | null;
  cellsReady: boolean;
  // Cell outlines the worker holds; barcodes must line up one-to-one with them.
  nCells: number;
  selectCells: (ring: number[]) => Promise<Uint32Array>;
  loadBarcodes: (uuid: string) => Promise<string[]>;
  // Used to name the downloaded file.
  tissueLabel: string;
}

export type LassoColor = [number, number, number];
const DEFAULT_LASSO_COLOR: LassoColor = [255, 235, 59];
const LASSO_FILL_ALPHA = 40;

// Lasso selection: draw a region, find the cells inside it, hand out their
// barcodes. Mirrors useCellsLayer / useTranscriptsLayer — owns its state and
// returns the deck layers plus the sidebar content.
export const useLassoTool = ({
  open,
  uuid,
  cellsReady,
  nCells,
  selectCells,
  loadBarcodes,
  tissueLabel,
}: UseLassoToolArgs) => {
  const [drawing, setDrawing] = useState(false);
  const [selection, setSelection] = useState<LassoSelection | null>(null);
  const [color, setColor] = useState<LassoColor>(DEFAULT_LASSO_COLOR);

  // Opening the panel arms drawing; closing it disarms. A finished lasso also
  // disarms (see complete), so the view can be panned to look at the result.
  useEffect(() => {
    setDrawing(open);
  }, [open]);

  // Latest values for async callbacks that must not be re-created per render.
  const uuidRef = useRef(uuid);
  uuidRef.current = uuid;
  const nCellsRef = useRef(nCells);
  nCellsRef.current = nCells;
  // Bumped by every new lasso and tissue switch; a result for an older value is stale.
  const generationRef = useRef(0);

  // Barcodes for the whole table are read once per tissue, on first copy or
  // download — not at selection time — and only the active tissue's are kept.
  const barcodeCacheRef = useRef<{ uuid: string; promise: Promise<string[]> } | null>(null);

  useEffect(() => {
    generationRef.current++;
    barcodeCacheRef.current = null;
    setSelection(null);
  }, [uuid]);

  const complete = useCallback(
    (ring: number[]) => {
      const currentUuid = uuidRef.current;
      if (!currentUuid) return;
      const generation = ++generationRef.current;
      setDrawing(false);
      setSelection({ uuid: currentUuid, ring, indices: null, error: null });
      selectCells(ring)
        .then((indices) => {
          if (generation !== generationRef.current) return;
          setSelection({ uuid: currentUuid, ring, indices, error: null });
        })
        .catch((err) => {
          if (generation !== generationRef.current) return;
          console.error('Lasso selection failed:', err);
          setSelection({
            uuid: currentUuid,
            ring,
            indices: null,
            error: err instanceof Error ? err.message : 'Selection failed',
          });
        });
    },
    [selectCells],
  );

  const clear = useCallback(() => {
    generationRef.current++;
    setSelection(null);
    setDrawing(true);
  }, []);

  const getBarcodes = useCallback(async (): Promise<string[]> => {
    const indices = selection?.indices;
    const currentUuid = uuidRef.current;
    if (!indices || !currentUuid) return [];

    let cached = barcodeCacheRef.current;
    if (cached?.uuid !== currentUuid) {
      const promise = loadBarcodes(currentUuid);
      cached = { uuid: currentUuid, promise };
      barcodeCacheRef.current = cached;
      // A failed read must not stick: the next click retries.
      promise.catch(() => {
        if (barcodeCacheRef.current?.promise === promise) barcodeCacheRef.current = null;
      });
    }
    const all = await cached.promise;
    if (currentUuid !== uuidRef.current) throw new Error('The tissue changed');
    // Indices are positions in the cell outlines; they only name barcodes when
    // the table has the same rows (an alternative segmentation may not).
    if (all.length !== nCellsRef.current) {
      throw new Error(
        `The cell table has ${all.length.toLocaleString()} rows but the cell outlines have ${nCellsRef.current.toLocaleString()}, so barcodes cannot be matched.`,
      );
    }
    return Array.from(indices, (i) => all[i]);
  }, [selection, loadBarcodes]);

  const layers = useMemo(() => {
    if (!selection || selection.ring.length < 6) return [];
    const polygon: [number, number][] = [];
    for (let i = 0; i < selection.ring.length; i += 2) {
      polygon.push([selection.ring[i], selection.ring[i + 1]]);
    }
    return [
      new PolygonLayer({
        id: 'lasso-selection',
        data: [polygon],
        getPolygon: (d: [number, number][]) => d,
        filled: true,
        stroked: true,
        getFillColor: [...color, LASSO_FILL_ALPHA],
        getLineColor: [...color, 255],
        getLineWidth: 2,
        lineWidthUnits: 'pixels',
        pickable: false,
      }),
    ];
  }, [selection, color]);

  const renderControls = () => (
    <LassoMenu
      drawing={drawing}
      cellsReady={cellsReady}
      onToggleDrawing={() => setDrawing((d) => !d)}
      color={color}
      onColorChange={setColor}
      computing={!!selection && !selection.indices && !selection.error}
      error={selection?.error ?? null}
      selectedCount={selection?.indices?.length ?? null}
      totalCells={nCells}
      getBarcodes={getBarcodes}
      onClear={clear}
      fileStem={`${tissueLabel}_lasso`}
    />
  );

  return {
    layers,
    renderControls,
    drawing: drawing && cellsReady,
    color,
    complete,
    selectedCount: selection?.indices?.length ?? 0,
  };
};
