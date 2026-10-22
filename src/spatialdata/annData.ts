// AnnData (zarr v3, encoding 0.2.0) column reads for a SpatialData table.
// Differs from the allen cells/ layout in the ways that matter to CellsLayer:
// a categorical's `categories` is a child array (not a .zattrs attr), strings
// are plain `string-array` columns, and integer columns decode to BigInt64Array.
// Everything is normalized here to the two shapes the cells layer consumes.

import * as zarr from 'zarrita';
import { MAX_PLOTTABLE_CATEGORIES } from '../config/constants';
import type { CellAnnotationColumn } from '../config/types';
import { toCellCodes, toNumberArray } from '../utils/functions';

// Cells with a missing value get UNLABELED_CELL_CODE (no category), so they are
// hidden rather than grouped as one more category.
export type ObsColumn = CellAnnotationColumn;

type Readable = ArrayLike<unknown> & { get?: (i: number) => unknown };

const at = (data: Readable, i: number): unknown =>
  typeof data.get === 'function' ? data.get(i) : data[i];

// Numbers at their stored precision (int64 arrives as BigInt); masked entries
// of a nullable column become NaN, which every consumer already skips.
export const toNumbers = (data: Readable, mask?: Readable | null): ArrayLike<number> => {
  const numbers = toNumberArray(data as ArrayLike<number | bigint>);
  if (!mask) return numbers;
  const out = Float64Array.from(numbers);
  for (let i = 0; i < out.length; i++) if (at(mask, i)) out[i] = NaN;
  return out;
};

// Stored category codes as cell codes: negative (missing) or out-of-range codes
// become UNLABELED_CELL_CODE. Columns past MAX_PLOTTABLE_CATEGORIES are returned
// anyway; the cells layer refuses to plot them.
export const normalizeCategorical = (
  categories: ArrayLike<unknown>,
  codes: ArrayLike<number>,
): ObsColumn => {
  const cats = Array.from(categories, String);
  return { kind: 'categorical', categories: cats, codes: toCellCodes(codes, cats.length) };
};

// Distinct values in first-seen order would make category order depend on
// cell order; sorted matches how anndata/pandas build categoricals.
export const valuesToCategorical = (data: Readable, mask?: Readable | null): ObsColumn => {
  const codeOf = new Map<string, number>();
  const raw = new Int32Array(data.length);
  const seen: string[] = [];
  for (let i = 0; i < data.length; i++) {
    const v = at(data, i);
    if ((mask && at(mask, i)) || v === null || v === undefined || v === '') {
      raw[i] = -1;
      continue;
    }
    const key = String(v);
    let code = codeOf.get(key);
    if (code === undefined) {
      // One past the limit is enough to know it can't be plotted; a per-cell
      // id column (200k distinct values) isn't worth categorizing in full.
      if (seen.length === MAX_PLOTTABLE_CATEGORIES) {
        return { kind: 'categorical', categories: [...seen, key], codes: new Uint8Array(0) };
      }
      code = seen.length;
      codeOf.set(key, code);
      seen.push(key);
    }
    raw[i] = code;
  }
  const sorted = [...seen].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const rank = new Int32Array(seen.length);
  sorted.forEach((name, r) => {
    rank[codeOf.get(name)!] = r;
  });
  const remapped = new Int32Array(raw.length);
  for (let i = 0; i < raw.length; i++) remapped[i] = raw[i] < 0 ? -1 : rank[raw[i]];
  return normalizeCategorical(sorted, remapped);
};

type Node = zarr.Array<zarr.DataType, zarr.Readable> | zarr.Group<zarr.Readable>;

const readArray = async (node: Node) => {
  if (!(node instanceof zarr.Array)) throw new Error(`${node.path} is not an array`);
  return (await zarr.get(node)).data as Readable;
};

const openChild = (loc: zarr.Location<zarr.Readable>, child: string) =>
  zarr.open(loc.resolve(child)) as Promise<Node>;

const isStringDtype = (dtype: string) => dtype === 'string' || dtype.startsWith('v2:object');

// One obs (or var) column, normalized. `location` is the dataframe group
// (…/tables/<table>/obs).
export const readDataFrameColumn = async (
  location: zarr.Location<zarr.Readable>,
  name: string,
): Promise<ObsColumn> => {
  const node = await openChild(location, name);
  const encoding = (node.attrs as Record<string, unknown>)['encoding-type'];

  if (node instanceof zarr.Array) {
    const data = await readArray(node);
    if (isStringDtype(node.dtype) || node.dtype === 'bool') return valuesToCategorical(data);
    return { kind: 'numeric', values: toNumbers(data) };
  }

  const loc = location.resolve(name);
  if (encoding === 'categorical') {
    const [categories, codes] = await Promise.all([
      openChild(loc, 'categories').then(readArray),
      openChild(loc, 'codes').then(readArray),
    ]);
    return normalizeCategorical(categories, codes as ArrayLike<number>);
  }
  if (encoding === 'nullable-integer' || encoding === 'nullable-boolean') {
    const [values, mask] = await Promise.all([
      openChild(loc, 'values').then(readArray),
      openChild(loc, 'mask').then(readArray),
    ]);
    return encoding === 'nullable-boolean'
      ? valuesToCategorical(values, mask)
      : { kind: 'numeric', values: toNumbers(values, mask) };
  }
  if (encoding === 'nullable-string-array') {
    const [values, mask] = await Promise.all([
      openChild(loc, 'values').then(readArray),
      openChild(loc, 'mask').then(readArray),
    ]);
    return valuesToCategorical(values, mask);
  }
  throw new Error(`Unsupported anndata column encoding '${String(encoding)}' for ${name}`);
};

// The dataframe's index column (obs/var `_index` attr), as strings.
export const readDataFrameIndex = async (
  location: zarr.Location<zarr.Readable>,
): Promise<string[]> => {
  const group = await zarr.open(location, { kind: 'group' });
  const indexKey = String((group.attrs as Record<string, unknown>)._index ?? '_index');
  return readStringColumn(location, indexKey);
};

// A raw column as strings (join keys such as cell_id), without categorizing: a
// string array, a nullable-string-array (masked entries are ""), or a categorical.
export const readStringColumn = async (
  location: zarr.Location<zarr.Readable>,
  name: string,
): Promise<string[]> => {
  const node = await openChild(location, name);
  if (node instanceof zarr.Array) {
    const data = await readArray(node);
    return Array.from({ length: data.length }, (_, i) => String(at(data, i)));
  }
  const loc = location.resolve(name);
  if ((node.attrs as Record<string, unknown>)['encoding-type'] === 'nullable-string-array') {
    const [values, mask] = await Promise.all([
      openChild(loc, 'values').then(readArray),
      openChild(loc, 'mask').then(readArray),
    ]);
    return Array.from({ length: values.length }, (_, i) =>
      at(mask, i) ? '' : String(at(values, i)),
    );
  }
  const [categories, codes] = await Promise.all([
    openChild(loc, 'categories').then(readArray),
    openChild(loc, 'codes').then(readArray),
  ]);
  return Array.from({ length: codes.length }, (_, i) =>
    String(at(categories, at(codes, i) as number)),
  );
};
