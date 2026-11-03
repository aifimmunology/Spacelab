// The xy2d / d2xy pair of py/src/spacelab/hlod/hilbert.py; both must produce
// identical indices (tests/fixtures/hilbert.json checks it). d is accumulated
// by multiplication: 4^16 - 1 overflows JavaScript's 32-bit bitwise operators.

export const xy2d = (order: number, x: number, y: number): number => {
  const n = 2 ** order;
  let d = 0;
  for (let s = n / 2; s >= 1; s /= 2) {
    const rx = (x & s) !== 0 ? 1 : 0;
    const ry = (y & s) !== 0 ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    if (ry === 0) {
      if (rx === 1) {
        x = n - 1 - x; // n, not s
        y = n - 1 - y;
      }
      const t = x;
      x = y;
      y = t;
    }
  }
  return d;
};

export const d2xy = (order: number, d: number): [number, number] => {
  const n = 2 ** order;
  let x = 0;
  let y = 0;
  let t = d;
  for (let s = 1; s < n; s *= 2) {
    const rx = 1 & Math.floor(t / 2);
    const ry = 1 & (t ^ rx);
    if (ry === 0) {
      if (rx === 1) {
        x = s - 1 - x;
        y = s - 1 - y;
      }
      const tmp = x;
      x = y;
      y = tmp;
    }
    x += s * rx;
    y += s * ry;
    t = Math.floor(t / 4);
  }
  return [x, y];
};
