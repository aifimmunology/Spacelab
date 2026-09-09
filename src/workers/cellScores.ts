import * as zarr from 'zarrita';

export interface CellScoreResult {
  scoreValues: Float32Array;
  scoreRange: [number, number];
  missingGenes: string[];
}

export interface CellScoreWorkerCalculateMessage {
  type: 'CALCULATE';
  requestId: number;
  rootUrl: string;
  datasetUuid: string;
  genes: string[];
  weights: Record<string, number>;
  useZScore: boolean;
}

export interface CellScoreWorkerCancelMessage {
  type: 'CANCEL';
  requestId: number;
}

export type CellScoreWorkerRequest = CellScoreWorkerCalculateMessage | CellScoreWorkerCancelMessage;

export type CellScoreWorkerResponse =
  | ({ type: 'SUCCESS'; requestId: number } & CellScoreResult)
  | { type: 'CANCELLED'; requestId: number }
  | { type: 'ERROR'; requestId: number; message: string; name: string };

const abortableStoreOptions = (signal?: AbortSignal) =>
  signal ? { overrides: { signal } } : undefined;

const rethrowAbort = (error: unknown, signal?: AbortSignal) => {
  if (signal?.aborted) signal.throwIfAborted();
  if (error instanceof Error && error.name === 'AbortError') throw error;
};

interface NumericExpressionChunk {
  data: ArrayLike<number>;
  shape: number[];
  stride: number[];
}

export interface ExpressionColumnGroup {
  start: number;
  stop: number;
  columns: number[];
}

const EXPRESSION_CACHE_MAX_BYTES = 16 * 1024 * 1024;
const expressionChunkCache = new Map<string, { chunk: NumericExpressionChunk; bytes: number }>();
let expressionChunkCacheBytes = 0;

export const clearCellExpressionCache = (): void => {
  expressionChunkCache.clear();
  expressionChunkCacheBytes = 0;
};

export const planExpressionColumnGroups = (
  columns: number[],
  geneCount: number,
  chunkWidth: number,
): ExpressionColumnGroup[] => {
  if (!Number.isSafeInteger(geneCount) || geneCount < 0) {
    throw new Error('Cell-expression gene count is invalid.');
  }
  if (!Number.isSafeInteger(chunkWidth) || chunkWidth <= 0) {
    throw new Error('Cell-expression chunk width is invalid.');
  }

  const groups = new Map<number, ExpressionColumnGroup>();
  for (const column of new Set(columns)) {
    if (!Number.isSafeInteger(column) || column < 0 || column >= geneCount) {
      throw new Error('Cell-expression gene column is out of bounds.');
    }
    const start = Math.floor(column / chunkWidth) * chunkWidth;
    let group = groups.get(start);
    if (!group) {
      group = { start, stop: Math.min(start + chunkWidth, geneCount), columns: [] };
      groups.set(start, group);
    }
    group.columns.push(column);
  }
  return [...groups.values()].sort((left, right) => left.start - right.start);
};

const cachedExpressionChunk = (key: string): NumericExpressionChunk | undefined => {
  const cached = expressionChunkCache.get(key);
  if (!cached) return undefined;
  expressionChunkCache.delete(key);
  expressionChunkCache.set(key, cached);
  return cached.chunk;
};

const expressionChunkBytes = (chunk: NumericExpressionChunk): number => {
  if (ArrayBuffer.isView(chunk.data)) return chunk.data.byteLength;
  return chunk.data.length * Float64Array.BYTES_PER_ELEMENT;
};

const cacheExpressionChunk = (key: string, chunk: NumericExpressionChunk): void => {
  const bytes = expressionChunkBytes(chunk);
  if (bytes > EXPRESSION_CACHE_MAX_BYTES) return;
  const existing = expressionChunkCache.get(key);
  if (existing) {
    expressionChunkCacheBytes -= existing.bytes;
    expressionChunkCache.delete(key);
  }
  while (
    expressionChunkCacheBytes + bytes > EXPRESSION_CACHE_MAX_BYTES &&
    expressionChunkCache.size > 0
  ) {
    const oldestKey = expressionChunkCache.keys().next().value;
    if (typeof oldestKey !== 'string') break;
    const oldest = expressionChunkCache.get(oldestKey);
    expressionChunkCache.delete(oldestKey);
    expressionChunkCacheBytes -= oldest?.bytes ?? 0;
  }
  expressionChunkCache.set(key, { chunk, bytes });
  expressionChunkCacheBytes += bytes;
};

export const requirePositiveScoreWeights = (weights: Readonly<Record<string, number>>): void => {
  for (const [gene, weight] of Object.entries(weights)) {
    if (!Number.isFinite(weight) || weight <= 0) {
      throw new Error(`Gene-score weight for “${gene}” must be a finite number greater than zero.`);
    }
  }
};

const scoreWeightFor = (weights: Readonly<Record<string, number>>, gene: string) =>
  Object.hasOwn(weights, gene) ? weights[gene] : 1;

// Gene names for columns of cells/X. The signal is attached to every store so
// aborting a score request also aborts metadata and fallback-index reads.
export const loadCellExpressionGeneNames = async (
  rootUrl: string,
  uuid: string,
  signal?: AbortSignal,
): Promise<string[]> => {
  signal?.throwIfAborted();
  try {
    const groupStore = new zarr.FetchStore(
      `${rootUrl}/${uuid}-spatial-viz.zarr/cells/`,
      abortableStoreOptions(signal),
    );
    const group = await zarr.open(groupStore, { kind: 'group' });
    signal?.throwIfAborted();
    const fromAttribute = (group.attrs as Record<string, unknown>).X_gene_names;
    if (Array.isArray(fromAttribute) && fromAttribute.length > 0) {
      return fromAttribute.filter((name): name is string => typeof name === 'string');
    }
  } catch (error) {
    rethrowAbort(error, signal);
  }

  try {
    const variableGroupStore = new zarr.FetchStore(
      `${rootUrl}/${uuid}-spatial-viz.zarr/cells/var/`,
      abortableStoreOptions(signal),
    );
    const variableGroup = await zarr.open(variableGroupStore, { kind: 'group' });
    signal?.throwIfAborted();
    const indexAttribute = (variableGroup.attrs as Record<string, unknown>)._index;
    const indexKey = typeof indexAttribute === 'string' ? indexAttribute : '_index';
    const indexStore = new zarr.FetchStore(
      `${rootUrl}/${uuid}-spatial-viz.zarr/cells/var/${indexKey}/`,
      abortableStoreOptions(signal),
    );
    const indexArray = await zarr.open(indexStore, { kind: 'array' });
    const indexChunk = await zarr.get(indexArray);
    signal?.throwIfAborted();
    return Array.from(indexChunk.data as ArrayLike<unknown>).map(String);
  } catch (error) {
    rethrowAbort(error, signal);
    console.warn('Could not load cells.X gene names', error);
    return [];
  }
};

const SCORE_YIELD_INTERVAL = 262_144;

const yieldForCancellation = async (signal: AbortSignal) => {
  signal.throwIfAborted();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  signal.throwIfAborted();
};

const asNumericExpressionChunk = (
  value: unknown,
  expectedWidth: number,
): NumericExpressionChunk => {
  if (!value || typeof value !== 'object' || !('data' in value)) {
    throw new Error('Cell-expression request returned an invalid chunk.');
  }
  const candidate = value as {
    data: ArrayLike<number>;
    shape?: number[];
    stride?: number[];
  };
  if (!candidate.data || !Number.isSafeInteger(candidate.data.length)) {
    throw new Error('Cell-expression request returned invalid values.');
  }
  const shape = candidate.shape ?? [candidate.data.length / expectedWidth, expectedWidth];
  if (
    shape.length !== 2 ||
    !Number.isSafeInteger(shape[0]) ||
    shape[0] < 0 ||
    shape[1] !== expectedWidth ||
    shape[0] * shape[1] !== candidate.data.length
  ) {
    throw new Error('Cell-expression request returned an unexpected shape.');
  }
  const stride = candidate.stride ?? [expectedWidth, 1];
  if (
    stride.length !== 2 ||
    stride.some((value) => !Number.isSafeInteger(value) || value < 0) ||
    (shape[0] > 0 &&
      shape[1] > 0 &&
      (shape[0] - 1) * stride[0] + (shape[1] - 1) * stride[1] >= candidate.data.length)
  ) {
    throw new Error('Cell-expression request returned invalid strides.');
  }
  return {
    data: candidate.data,
    shape,
    stride,
  };
};

const expressionValue = (chunk: NumericExpressionChunk, row: number, column: number): number =>
  Number(chunk.data[row * chunk.stride[0] + column * chunk.stride[1]]);

const expressionArrayChunkWidth = (expressionArray: { chunks?: number[] }): number => {
  const width = expressionArray.chunks?.[1];
  return Number.isSafeInteger(width) && (width ?? 0) > 0 ? (width as number) : 1;
};

const loadExpressionGroup = async (
  expressionArray: Awaited<ReturnType<typeof zarr.open>>,
  cachePrefix: string,
  group: ExpressionColumnGroup,
  signal?: AbortSignal,
): Promise<NumericExpressionChunk> => {
  signal?.throwIfAborted();
  const key = `${cachePrefix}:${group.start}:${group.stop}`;
  const cached = cachedExpressionChunk(key);
  if (cached) return cached;
  if (expressionArray.kind !== 'array') {
    throw new Error('Cell-expression X is not a dense Zarr array.');
  }
  const loaded = await zarr.get(expressionArray, [null, zarr.slice(group.start, group.stop)], {
    signal,
  });
  signal?.throwIfAborted();
  const chunk = asNumericExpressionChunk(loaded, group.stop - group.start);
  cacheExpressionChunk(key, chunk);
  return chunk;
};

const openExpressionArray = async (rootUrl: string, uuid: string, signal?: AbortSignal) => {
  const expressionStore = new zarr.FetchStore(
    `${rootUrl}/${uuid}-spatial-viz.zarr/cells/X/`,
    abortableStoreOptions(signal),
  );
  const expressionArray = await zarr.open(expressionStore, { kind: 'array' });
  signal?.throwIfAborted();
  if (expressionArray.shape.length !== 2) {
    throw new Error('Cell-expression X must be a two-dimensional array.');
  }
  return expressionArray;
};

export const loadCellExpressionColumn = async (
  rootUrl: string,
  uuid: string,
  column: number,
  signal?: AbortSignal,
): Promise<Float32Array> => {
  const expressionArray = await openExpressionArray(rootUrl, uuid, signal);
  const chunkWidth = expressionArrayChunkWidth(expressionArray);
  const group = planExpressionColumnGroups([column], expressionArray.shape[1], chunkWidth)[0];
  const cachePrefix = `${rootUrl}/${uuid}:${expressionArray.shape.join('x')}:${expressionArray.chunks.join('x')}`;
  const chunk = await loadExpressionGroup(expressionArray, cachePrefix, group, signal);
  const localColumn = column - group.start;
  const cellCount = chunk.shape[0];
  if (
    localColumn === 0 &&
    chunk.shape[1] === 1 &&
    chunk.stride[0] === 1 &&
    chunk.stride[1] === 1 &&
    chunk.data instanceof Float32Array
  ) {
    return chunk.data;
  }
  const values = new Float32Array(cellCount);
  for (let index = 0; index < cellCount; index++) {
    if (signal && index > 0 && index % SCORE_YIELD_INTERVAL === 0) {
      await yieldForCancellation(signal);
    }
    values[index] = expressionValue(chunk, index, localColumn);
  }
  return values;
};

export const loadCellScores = async (
  rootUrl: string,
  uuid: string,
  genes: string[],
  weights: Record<string, number>,
  useZScore = false,
  signal?: AbortSignal,
): Promise<CellScoreResult> => {
  signal?.throwIfAborted();
  requirePositiveScoreWeights(weights);
  const names = await loadCellExpressionGeneNames(rootUrl, uuid, signal);
  signal?.throwIfAborted();

  const missingGenes: string[] = [];
  const resolved: { column: number; weight: number }[] = [];
  for (const gene of genes) {
    const column = names.indexOf(gene);
    if (column === -1) missingGenes.push(gene);
    else resolved.push({ column, weight: scoreWeightFor(weights, gene) });
  }
  if (resolved.length === 0) {
    return { scoreValues: new Float32Array(), scoreRange: [0, 1], missingGenes };
  }

  const expressionArray = await openExpressionArray(rootUrl, uuid, signal);
  const chunkWidth = expressionArrayChunkWidth(expressionArray);
  const groups = planExpressionColumnGroups(
    resolved.map(({ column }) => column),
    expressionArray.shape[1],
    chunkWidth,
  );
  const resolvedByColumn = new Map(resolved.map((item) => [item.column, item]));
  const cachePrefix = `${rootUrl}/${uuid}:${expressionArray.shape.join('x')}:${expressionArray.chunks.join('x')}`;

  let cellCount = 0;
  let weightedSum: Float64Array | null = null;
  let weightTotal: Float64Array | null = null;

  for (const group of groups) {
    signal?.throwIfAborted();
    const columnChunk = await loadExpressionGroup(expressionArray, cachePrefix, group, signal);
    signal?.throwIfAborted();
    if (!weightedSum) {
      cellCount = columnChunk.shape[0];
      weightedSum = new Float64Array(cellCount);
      weightTotal = new Float64Array(cellCount);
    } else if (columnChunk.shape[0] !== cellCount) {
      throw new Error('Gene-score expression columns have inconsistent cell counts.');
    }

    for (const column of group.columns) {
      const resolvedGene = resolvedByColumn.get(column);
      if (!resolvedGene) continue;
      const localColumn = column - group.start;
      let mean = 0;
      let standardDeviation = 1;
      if (useZScore) {
        let sum = 0;
        let sumOfSquares = 0;
        let finiteCount = 0;
        for (let index = 0; index < cellCount; index++) {
          if (signal && index > 0 && index % SCORE_YIELD_INTERVAL === 0) {
            await yieldForCancellation(signal);
          }
          const value = expressionValue(columnChunk, index, localColumn);
          if (Number.isFinite(value)) {
            sum += value;
            sumOfSquares += value * value;
            finiteCount += 1;
          }
        }
        if (finiteCount > 0) {
          mean = sum / finiteCount;
          const variance = sumOfSquares / finiteCount - mean * mean;
          standardDeviation = variance > 0 ? Math.sqrt(variance) : 1;
        }
      }

      for (let index = 0; index < cellCount; index++) {
        if (signal && index > 0 && index % SCORE_YIELD_INTERVAL === 0) {
          await yieldForCancellation(signal);
        }
        const value = expressionValue(columnChunk, index, localColumn);
        if (Number.isFinite(value)) {
          const contribution = useZScore ? (value - mean) / standardDeviation : value;
          weightedSum[index] += resolvedGene.weight * contribution;
          weightTotal![index] += resolvedGene.weight;
        }
      }
    }
  }

  const scoreValues = new Float32Array(cellCount);
  let minimum = Infinity;
  let maximum = -Infinity;
  for (let index = 0; index < cellCount; index++) {
    if (signal && index > 0 && index % SCORE_YIELD_INTERVAL === 0) {
      await yieldForCancellation(signal);
    }
    const denominator = weightTotal![index];
    const score = denominator > 0 ? weightedSum![index] / denominator : NaN;
    scoreValues[index] = score;
    if (Number.isFinite(score)) {
      if (score < minimum) minimum = score;
      if (score > maximum) maximum = score;
    }
  }

  return {
    scoreValues,
    scoreRange: minimum <= maximum ? [minimum, maximum] : [0, 1],
    missingGenes,
  };
};

export const requireCellScoreResult = async (
  calculation: Promise<CellScoreResult>,
): Promise<CellScoreResult> => {
  const result = await calculation;
  let hasFiniteValue = false;
  for (let index = 0; index < result.scoreValues.length; index++) {
    if (Number.isFinite(result.scoreValues[index])) {
      hasFiniteValue = true;
      break;
    }
  }
  if (!hasFiniteValue) {
    const missing = result.missingGenes.length
      ? ` Missing from the cell-expression matrix: ${result.missingGenes.join(', ')}.`
      : '';
    throw new Error(`No per-cell values were available for the requested gene score.${missing}`);
  }
  return result;
};
