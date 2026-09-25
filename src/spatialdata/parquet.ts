// Thin hyparquet wrapper for the SpatialData workers: open a remote file by
// range requests and stream selected columns one row group at a time, so a
// 3M-row transcript part never has all its columns decoded at once.

import {
  type FileMetaData,
  asyncBufferFromUrl,
  parquetMetadataAsync,
  parquetRead,
  parquetSchema,
} from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import type { ParquetFile } from './store';

export interface OpenParquet {
  url: string;
  file: Awaited<ReturnType<typeof asyncBufferFromUrl>>;
  metadata: FileMetaData;
}

export const openParquet = async ({ url, byteLength }: ParquetFile): Promise<OpenParquet> => {
  const file = await asyncBufferFromUrl({ url, byteLength });
  return { url, file, metadata: await parquetMetadataAsync(file) };
};

export const columnNames = (metadata: FileMetaData): string[] =>
  parquetSchema(metadata).children.map((c) => c.element.name);

export const keyValue = (metadata: FileMetaData, key: string): string | undefined =>
  metadata.key_value_metadata?.find((kv) => kv.key === key)?.value ?? undefined;

// The pandas index column (e.g. shapes' cell_id), when the writer recorded one.
export const pandasIndexColumn = (metadata: FileMetaData): string | null => {
  try {
    const index = JSON.parse(keyValue(metadata, 'pandas') ?? '{}').index_columns?.[0];
    return typeof index === 'string' ? index : null;
  } catch {
    return null;
  }
};

export const rowCount = (metadata: FileMetaData): number => Number(metadata.num_rows);

type Columns = Record<string, ArrayLike<any>>;

// Concatenates a column's chunks (normally exactly one per row group) and trims
// them to [rowStart, rowEnd): hyparquet may hand back rows outside the range.
const assemble = (
  chunks: { rowStart: number; data: ArrayLike<any> }[],
  rowStart: number,
  rowEnd: number,
): ArrayLike<any> => {
  chunks.sort((a, b) => a.rowStart - b.rowStart);
  if (
    chunks.length === 1 &&
    chunks[0].rowStart === rowStart &&
    chunks[0].data.length === rowEnd - rowStart
  ) {
    return chunks[0].data;
  }
  const out: any[] = new Array(rowEnd - rowStart);
  for (const { rowStart: s, data } of chunks) {
    for (let i = 0; i < data.length; i++) {
      const row = s + i;
      if (row >= rowStart && row < rowEnd) out[row - rowStart] = data[i];
    }
  }
  return out;
};

// Calls `onRowGroup` once per row group with every requested column decoded.
// Geometry columns come back as raw WKB bytes rather than hyparquet's GeoJSON.
export const readRowGroups = async (
  pq: OpenParquet,
  columns: string[],
  onRowGroup: (cols: Columns, rowStart: number, rowEnd: number) => void,
  signal?: { aborted: boolean },
): Promise<void> => {
  let rowStart = 0;
  for (const rg of pq.metadata.row_groups) {
    if (signal?.aborted) return;
    const rowEnd = rowStart + Number(rg.num_rows);
    const chunks = new Map<string, { rowStart: number; data: ArrayLike<any> }[]>();
    await parquetRead({
      file: pq.file,
      metadata: pq.metadata,
      columns,
      rowStart,
      rowEnd,
      compressors,
      parsers: { geometryFromBytes: (bytes: Uint8Array) => bytes },
      onChunk: ({ columnName, columnData, rowStart: s }) => {
        const list = chunks.get(columnName) ?? [];
        list.push({ rowStart: s, data: columnData });
        chunks.set(columnName, list);
      },
    });
    const cols: Columns = {};
    for (const name of columns) cols[name] = assemble(chunks.get(name) ?? [], rowStart, rowEnd);
    onRowGroup(cols, rowStart, rowEnd);
    rowStart = rowEnd;
  }
};
