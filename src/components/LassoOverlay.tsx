import type React from 'react';
import type { RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';

import { tissueFrame, useUmapStacked, type UmapSide } from './UmapPane';

// Pointer moves closer than this to the last kept point are dropped, so a slow
// drag doesn't pile up thousands of near-duplicate vertices.
const MIN_POINT_SPACING_PX = 3;
// A click or a twitch is not a lasso.
const MIN_POINTS = 3;

type ScreenPoint = [number, number];

interface LassoOverlayProps {
  active: boolean;
  deckRef: RefObject<any>;
  // Flat world-space [x, y, ...] ring, in image-pixel coordinates (the space the
  // cell outlines live in).
  onComplete: (ring: number[]) => void;
  color: [number, number, number];
  clearFill?: boolean;
  dashed?: boolean;
  // The overlay covers only the tissue canvas, so a UMAP pane beside it is left out.
  umapSide?: UmapSide | null;
}

// Screen position -> world position through the detail view's own viewport, so
// the lasso stays correct under any pan/zoom and any canvas size.
export const unprojectToWorld = (
  deckRef: RefObject<any>,
  points: ScreenPoint[],
): number[] | null => {
  const deck = deckRef.current?.deck ?? deckRef.current;
  const viewport = deck?.getViewports?.().find((v: { id: string }) => v.id === 'detail');
  if (!viewport) return null;
  const ring: number[] = [];
  for (const [x, y] of points) {
    const [wx, wy] = viewport.unproject([x, y]);
    if (!Number.isFinite(wx) || !Number.isFinite(wy)) return null;
    ring.push(wx, wy);
  }
  return ring;
};

// Transparent layer over the deck canvas that turns a pointer drag into a lasso.
// It only exists while `active`, so panning and zooming work normally the rest
// of the time. Escape abandons a lasso in progress.
export default function LassoOverlay({
  active,
  deckRef,
  onComplete,
  color,
  clearFill = false,
  dashed = false,
  umapSide = null,
}: LassoOverlayProps) {
  // The ref is what pointer handlers read (always current); the state only
  // drives the redraw.
  const [points, setPoints] = useState<ScreenPoint[]>([]);
  const pointsRef = useRef<ScreenPoint[]>([]);
  const drawingRef = useRef(false);
  const stacked = useUmapStacked();

  const reset = () => {
    drawingRef.current = false;
    pointsRef.current = [];
    setPoints([]);
  };

  useEffect(() => {
    if (!active) {
      reset();
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && drawingRef.current) reset();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active]);

  if (!active) return null;

  const local = (e: React.PointerEvent<SVGSVGElement>): ScreenPoint => {
    const rect = e.currentTarget.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  };

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    pointsRef.current = [local(e)];
    setPoints(pointsRef.current);
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drawingRef.current) return;
    const p = local(e);
    const last = pointsRef.current[pointsRef.current.length - 1];
    if (last && Math.hypot(p[0] - last[0], p[1] - last[1]) < MIN_POINT_SPACING_PX) return;
    pointsRef.current = [...pointsRef.current, p];
    setPoints(pointsRef.current);
  };

  const finish = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drawingRef.current) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const drawn = pointsRef.current;
    reset();
    if (drawn.length < MIN_POINTS) return;
    const ring = unprojectToWorld(deckRef, drawn);
    if (ring) onComplete(ring);
  };

  const path = points.map(([x, y]) => `${x},${y}`).join(' ');

  return (
    <svg
      aria-label="Lasso drawing area"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={reset}
      style={{
        position: 'absolute',
        // Pointer coordinates are measured from the overlay's corner and
        // unprojected through the tissue canvas, so the two must share an origin.
        // An <svg> doesn't stretch between insets, so it is sized explicitly.
        ...tissueFrame(umapSide, stacked),
        zIndex: 5,
        cursor: 'crosshair',
        // Stops touch drags from scrolling/zooming the page instead of drawing.
        touchAction: 'none',
      }}
    >
      {points.length > 1 && (
        <>
          <polygon
            points={path}
            fill={clearFill ? 'none' : `rgba(${color.join(',')},0.15)`}
            stroke="none"
          />
          <polyline
            points={path}
            fill="none"
            stroke={`rgb(${color.join(',')})`}
            strokeWidth={2}
            strokeDasharray={dashed ? '8 6' : undefined}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </>
      )}
    </svg>
  );
}
