import type React from 'react';
import type { RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';

import { unprojectToWorld } from './LassoOverlay';
import { tissueFrame, useUmapStacked, type UmapSide } from './UmapPane';

// A click this close to the last point finishes the line (the second click of a
// double-click lands here) instead of adding a point on top of it.
const FINISH_RADIUS_PX = 6;

type ScreenPoint = [number, number];

interface LineOverlayProps {
  active: boolean;
  deckRef: RefObject<any>;
  // Flat world-space [x, y, ...] path of 2 to maxPoints points.
  onComplete: (path: number[]) => void;
  maxPoints: number;
  color: [number, number, number];
  // The band of included cells, on screen, so the line previews what it will take.
  bandWidthPx: number;
  umapSide?: UmapSide | null;
}

// Transparent layer over the deck canvas that turns clicks into an expression gradient
// path: each click places a point, up to maxPoints (the last one finishes it);
// double-click or Enter finishes early, Backspace takes back a point, Escape
// abandons the line. Like the lasso overlay, it exists only while drawing.
export default function LineOverlay({
  active,
  deckRef,
  onComplete,
  maxPoints,
  color,
  bandWidthPx,
  umapSide = null,
}: LineOverlayProps) {
  const [points, setPoints] = useState<ScreenPoint[]>([]);
  const [cursor, setCursor] = useState<ScreenPoint | null>(null);
  // Read by the key handler, which is bound once per activation.
  const pointsRef = useRef<ScreenPoint[]>([]);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;
  const stacked = useUmapStacked();

  const update = (next: ScreenPoint[]) => {
    pointsRef.current = next;
    setPoints(next);
  };

  const finish = (drawn: ScreenPoint[]) => {
    update([]);
    if (drawn.length < 2) return;
    const path = unprojectToWorld(deckRef, drawn);
    if (path) onCompleteRef.current(path);
  };

  useEffect(() => {
    if (!active) {
      update([]);
      setCursor(null);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (pointsRef.current.length === 0) return;
      if (e.key === 'Escape') update([]);
      else if (e.key === 'Backspace') update(pointsRef.current.slice(0, -1));
      else if (e.key === 'Enter') finish(pointsRef.current);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // finish only reads refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  if (!active) return null;

  const local = (e: React.PointerEvent<SVGSVGElement>): ScreenPoint => {
    const rect = e.currentTarget.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  };

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const p = local(e);
    const current = pointsRef.current;
    const last = current[current.length - 1];
    if (last && Math.hypot(p[0] - last[0], p[1] - last[1]) < FINISH_RADIUS_PX) {
      finish(current);
      return;
    }
    const next = [...current, p];
    if (next.length >= maxPoints) finish(next);
    else update(next);
  };

  const rgb = `rgb(${color.join(',')})`;
  const shown = cursor && points.length > 0 ? [...points, cursor] : points;
  const path = shown.map(([x, y]) => `${x},${y}`).join(' ');
  const placed = points.length;
  const hint =
    placed === 0
      ? `Click to place the first point (up to ${maxPoints})`
      : placed === 1
        ? `Point 2 of ${maxPoints} max`
        : `Point ${placed + 1} of ${maxPoints} max · double-click or Enter to finish`;

  return (
    <svg
      aria-label="Line drawing area"
      onPointerDown={onPointerDown}
      onPointerMove={(e) => setCursor(local(e))}
      onPointerLeave={() => setCursor(null)}
      style={{
        position: 'absolute',
        ...tissueFrame(umapSide, stacked),
        zIndex: 5,
        cursor: 'crosshair',
        touchAction: 'none',
      }}
    >
      {shown.length > 1 && (
        <>
          <polyline
            points={path}
            fill="none"
            stroke={rgb}
            strokeOpacity={0.18}
            strokeWidth={Math.max(bandWidthPx, 2)}
            strokeLinejoin="round"
            strokeLinecap="butt"
          />
          <polyline
            points={path}
            fill="none"
            stroke={rgb}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </>
      )}
      {points.map(([x, y], i) => (
        <circle
          // biome-ignore lint/suspicious/noArrayIndexKey: points are only appended or popped
          key={i}
          cx={x}
          cy={y}
          r={4}
          fill={rgb}
          stroke="black"
          strokeWidth={1}
        />
      ))}
      {cursor && (
        <text
          x={cursor[0] + 14}
          y={cursor[1] + 22}
          fill="white"
          stroke="black"
          strokeWidth={3}
          paintOrder="stroke"
          style={{ font: '12px sans-serif', pointerEvents: 'none', userSelect: 'none' }}
        >
          {hint}
        </text>
      )}
    </svg>
  );
}
