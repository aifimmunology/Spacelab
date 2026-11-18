// Shrinks a lasso ring (flat world-space [x, y, ...]) for carrying through a share
// blob. Applying a preset puts the user's lasso into the reload URL, and a long
// hand-drawn lasso is thousands of full-precision floats.
//
// Two steps, both far below cell size so the restored selection matches the drawn
// one: coordinates are rounded to 0.01 world units, and points that lie within a
// tolerance of the line through their neighbours are dropped (Ramer–Douglas–
// Peucker). The tolerance starts at 1e-4 of the ring's bounding-box diagonal and is
// only raised if the ring is still over `maxPoints`.

const round = (v: number) => Math.round(v * 100) / 100;

// Squared distance from (px, py) to the segment (ax, ay)-(bx, by).
function segDist2(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const ex = ax + t * dx - px;
  const ey = ay + t * dy - py;
  return ex * ex + ey * ey;
}

// Indices of the points RDP keeps at this tolerance. Iterative, so a long ring
// can't overflow the stack.
function rdpKeep(xs: number[], ys: number[], tol: number): number[] {
  const n = xs.length;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const tol2 = tol * tol;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop() as [number, number];
    let worst = -1;
    let worstD = tol2;
    for (let i = a + 1; i < b; i++) {
      const d = segDist2(xs[i], ys[i], xs[a], ys[a], xs[b], ys[b]);
      if (d > worstD) {
        worstD = d;
        worst = i;
      }
    }
    if (worst !== -1) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

export function compactRing(ring: number[], maxPoints = 2000): number[] {
  const n = Math.floor(ring.length / 2);
  if (n < 4) return ring.map(round);
  const xs: number[] = [];
  const ys: number[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = round(ring[2 * i]);
    const y = round(ring[2 * i + 1]);
    xs.push(x);
    ys.push(y);
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const diag = Math.hypot(maxX - minX, maxY - minY);
  if (diag === 0) return [xs[0], ys[0], xs[0], ys[0], xs[0], ys[0]];
  let tol = diag * 1e-4;
  let kept = rdpKeep(xs, ys, tol);
  while (kept.length > maxPoints) {
    tol *= 2;
    kept = rdpKeep(xs, ys, tol);
  }
  // A ring needs three points; RDP on a degenerate line can leave two.
  if (kept.length < 3) kept = [0, Math.floor(n / 2), n - 1];
  const out: number[] = [];
  for (const i of kept) out.push(xs[i], ys[i]);
  return out;
}
