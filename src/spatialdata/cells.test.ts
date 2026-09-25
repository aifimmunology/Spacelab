import { describe, it, expect } from 'vitest';
import { chooseJoin } from './cells';

describe('chooseJoin', () => {
  it("joins on the obs column named like the shapes' index", () => {
    expect(chooseJoin('cell_id', 10, ['cell_id', 'cell_area'], 12)).toEqual({
      mode: 'column',
      column: 'cell_id',
    });
  });

  it('falls back to row order only when the counts match', () => {
    expect(chooseJoin('cell_id', 10, ['cell_area'], 10)).toEqual({ mode: 'order' });
    expect(chooseJoin(null, 10, ['cell_area'], 10)).toEqual({ mode: 'order' });
  });

  it('gives up on annotating rather than mis-assigning rows', () => {
    expect(chooseJoin('cell_id', 10, ['cell_area'], 12)).toEqual({ mode: 'none' });
    expect(chooseJoin('cell_id', 10, [], 0)).toEqual({ mode: 'none' });
  });
});
