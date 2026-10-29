import { useEffect, useRef, useState } from 'react';
import { keyframes } from '@mui/system';

// Shared motion vocabulary. Every animation here moves only `transform` and
// `opacity`, which the compositor runs off the main thread, and fills
// `backwards` so no transform lingers once it ends (a leftover transform would
// make the element a containing block for its fixed/absolute children).
// prefers-reduced-motion is honored globally in index.css.

// Slight overshoot, so things settle like they have a little mass.
export const EASE_SPRING = 'cubic-bezier(0.34, 1.56, 0.64, 1)';
export const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';

export const popIn = keyframes`
  from { opacity: 0; transform: scale(0.85); }
  to { opacity: 1; transform: none; }
`;

export const riseIn = keyframes`
  from { opacity: 0; transform: translateY(10px) scale(0.98); }
  to { opacity: 1; transform: none; }
`;

export const slideInLeft = keyframes`
  from { opacity: 0; transform: translateX(-14px); }
  to { opacity: 1; transform: none; }
`;

export const slideInRight = keyframes`
  from { opacity: 0; transform: translateX(14px); }
  to { opacity: 1; transform: none; }
`;

export const zoomIn = keyframes`
  from { opacity: 0; transform: scale(1.04); }
  to { opacity: 1; transform: none; }
`;

export const spinIn = keyframes`
  from { opacity: 0; transform: rotate(-120deg) scale(0.4); }
  to { opacity: 1; transform: none; }
`;

// From-only, so a bar grows into whatever transform it already has (e.g. its
// scaleX(fraction)).
export const growX = keyframes`
  from { transform: scaleX(0); }
`;

export const growY = keyframes`
  from { transform: scaleY(0); }
`;

// A quick swell for a value that just changed (a score ticking over).
export const bump = keyframes`
  0% { transform: scale(1); }
  35% { transform: scale(1.18); }
  100% { transform: scale(1); }
`;

// MUI's top-right badge is positioned with this transform, so the bump keeps it.
export const badgeBump = keyframes`
  0% { transform: scale(1) translate(50%, -50%); }
  40% { transform: scale(1.45) translate(50%, -50%); }
  100% { transform: scale(1) translate(50%, -50%); }
`;

export const enter = (name: string, { duration = 320, delay = 0, easing = EASE_SPRING } = {}) => ({
  animation: `${name} ${duration}ms ${easing} ${delay}ms backwards`,
});

// Cascade delay for the i-th item of a list. Capped so a list of hundreds of
// cell types still finishes entering in a few hundred ms.
export const stagger = (i: number, step = 24, max = 14) => Math.min(i, max) * step;

// sx for a container whose direct children should cascade in, for markup that
// can't pass an index down (e.g. a render function).
export const cascadeChildren = (name: string, count = 8, step = 50) => {
  const sx: Record<string, object> = { '& > *': enter(name, { duration: 380 }) };
  for (let i = 2; i <= count; i++) {
    sx[`& > *:nth-of-type(${i})`] = { animationDelay: `${(i - 1) * step}ms` };
  }
  return sx;
};

export const prefersReducedMotion = () =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

// Tweens a displayed number toward `value` (count-up, like a score). State is
// local to the caller, so only the component showing the number re-renders.
export function useAnimatedNumber(value: number, duration = 650): number {
  const [shown, setShown] = useState(value);
  const shownRef = useRef(value);
  shownRef.current = shown;
  useEffect(() => {
    const from = shownRef.current;
    if (from === value || !Number.isFinite(value) || prefersReducedMotion()) {
      setShown(value);
      return;
    }
    const start = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - start) / duration);
      const eased = 1 - (1 - k) ** 3;
      setShown(k === 1 ? value : Math.round(from + (value - from) * eased));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, duration]);
  return shown;
}
