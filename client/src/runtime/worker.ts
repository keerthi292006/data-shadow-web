import { dispatchLocalFunction } from './functions';
import type { RuntimeWorkerRequest, RuntimeWorkerResponse } from './index';

interface WorkerScope {
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<RuntimeWorkerRequest>) => void
  ): void;
  postMessage(message: RuntimeWorkerResponse): void;
}

const workerScope = self as unknown as WorkerScope;

workerScope.addEventListener('message', (event) => {
  const { id, functionId, input } = event.data;
  void dispatchLocalFunction(functionId, input).then(
    (output) => workerScope.postMessage({ id, ok: true, output }),
    (error: unknown) =>
      workerScope.postMessage({
        id,
        ok: false,
        error: error instanceof Error ? error.message : 'Local computation failed.'
      })
  );
});
