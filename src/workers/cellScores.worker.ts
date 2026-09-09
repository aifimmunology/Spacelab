import {
  loadCellScores,
  requireCellScoreResult,
  type CellScoreWorkerCalculateMessage,
  type CellScoreWorkerRequest,
  type CellScoreWorkerResponse,
} from './cellScores';

const ctx: Worker = self as any;

let active: { requestId: number; controller: AbortController } | null = null;

const post = (message: CellScoreWorkerResponse, transfer: Transferable[] = []) => {
  ctx.postMessage(message, { transfer });
};

const calculate = async (message: CellScoreWorkerCalculateMessage) => {
  active?.controller.abort();
  const job = { requestId: message.requestId, controller: new AbortController() };
  active = job;

  try {
    const result = await requireCellScoreResult(
      loadCellScores(
        message.rootUrl,
        message.datasetUuid,
        message.genes,
        message.weights,
        message.useZScore,
        job.controller.signal,
      ),
    );
    if (active !== job || job.controller.signal.aborted) return;
    post({ type: 'SUCCESS', requestId: message.requestId, ...result }, [
      result.scoreValues.buffer,
    ] as Transferable[]);
  } catch (error) {
    if (active !== job) return;
    if (job.controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
      post({ type: 'CANCELLED', requestId: message.requestId });
    } else {
      post({
        type: 'ERROR',
        requestId: message.requestId,
        name: error instanceof Error ? error.name : 'Error',
        message: error instanceof Error ? error.message : 'Gene-score calculation failed.',
      });
    }
  } finally {
    if (active === job) active = null;
  }
};

ctx.onmessage = (event: MessageEvent<CellScoreWorkerRequest>) => {
  const message = event.data;
  if (message.type === 'CANCEL') {
    if (active?.requestId === message.requestId) active.controller.abort();
    return;
  }
  void calculate(message);
};
