import { describe, expect, it } from 'vitest';
import fixtures from '../../tests/fixtures/hlod/hilbert.json';
import { d2xy, xy2d } from './hilbert';

describe('hilbert', () => {
  it('matches the Python build on every fixture tuple, order 16 included', () => {
    expect(fixtures.length).toBe(1000);
    expect(fixtures.some((f) => f.order === 16)).toBe(true);
    for (const { order, x, y, d } of fixtures) expect(xy2d(order, x, y)).toBe(d);
  });

  it('has the documented order 1 and 2 vectors', () => {
    expect([xy2d(1, 0, 0), xy2d(1, 0, 1), xy2d(1, 1, 1), xy2d(1, 1, 0)]).toEqual([0, 1, 2, 3]);
    const order2: [number, number, number][] = [
      [0, 0, 0],
      [1, 0, 1],
      [1, 1, 2],
      [0, 1, 3],
      [0, 2, 4],
      [0, 3, 5],
      [1, 3, 6],
      [1, 2, 7],
      [2, 2, 8],
      [2, 3, 9],
      [3, 3, 10],
      [3, 2, 11],
      [3, 0, 15],
    ];
    for (const [x, y, d] of order2) expect(xy2d(2, x, y)).toBe(d);
  });

  it('d2xy inverts xy2d', () => {
    for (const { order, x, y, d } of fixtures.slice(0, 200)) expect(d2xy(order, d)).toEqual([x, y]);
  });
});
