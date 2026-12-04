import type { ExecutionDecision } from '../engine';
import type { LocalFunctionId } from './functions';

export const RUNTIME_TIMEOUT_MS = 2_000;

export type RuntimeFailureKind = 'timeout' | 'worker-error' | 'local-error';

export interface RuntimeFailure {
  readonly kind: RuntimeFailureKind;
  readonly functionId: string;
  readonly message: string;
}

export type ReplanAfterFailure = (
  failure: RuntimeFailure
) => ExecutionDecision | Promise<ExecutionDecision>;

export class LocalRuntimeError extends Error {
  constructor(
    message: string,
    readonly failure: RuntimeFailure,
    readonly replannedDecision: ExecutionDecision | null,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'LocalRuntimeError';
  }
}

export interface RuntimeWorkerRequest {
  readonly id: number;
  readonly functionId: string;
  readonly input: unknown;
}

export type RuntimeWorkerResponse =
  | { readonly id: number; readonly ok: true; readonly output: unknown }
  | { readonly id: number; readonly ok: false; readonly error: string };

export interface RuntimeWorker {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage(message: RuntimeWorkerRequest): void;
  terminate(): void;
}

export type RuntimeWorkerFactory = () => RuntimeWorker;

export interface RuntimePoolOptions {
  readonly hardwareConcurrency?: number | null;
  readonly timeoutMs?: number;
  readonly workerFactory?: RuntimeWorkerFactory | null;
}

export interface ExecuteOptions {
  readonly replan?: ReplanAfterFailure;
}

interface PendingTask {
  readonly id: number;
  readonly functionId: LocalFunctionId;
  readonly input: unknown;
  readonly resolve: (result: Record<string, unknown>) => void;
  readonly reject: (error: LocalRuntimeError) => void;
  readonly replan?: ReplanAfterFailure;
  timeout?: ReturnType<typeof setTimeout>;
}

interface WorkerSlot {
  readonly worker: RuntimeWorker;
  task?: PendingTask;
}

export function workerPoolSize(hardwareConcurrency?: number | null): number {
  const cores =
    typeof hardwareConcurrency === 'number' &&
    Number.isInteger(hardwareConcurrency) &&
    hardwareConcurrency > 0
      ? hardwareConcurrency
      : 1;
  return Math.max(1, cores - 1);
}

function createBrowserWorker(): RuntimeWorker {
  if (typeof Worker === 'undefined') {
    throw new Error('Web Workers are unavailable.');
  }
  return new Worker(new URL('./worker.ts', import.meta.url), {
    type: 'module'
  });
}

export class LocalRuntimePool {
  readonly maxWorkers: number;
  readonly timeoutMs: number;
  private readonly workerFactory: RuntimeWorkerFactory | null;
  private readonly queue: PendingTask[] = [];
  private readonly slots = new Set<WorkerSlot>();
  private nextTaskId = 1;

  constructor(options: RuntimePoolOptions = {}) {
    const cores =
      options.hardwareConcurrency ??
      (typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : null);
    this.maxWorkers = workerPoolSize(cores);
    this.timeoutMs = options.timeoutMs ?? RUNTIME_TIMEOUT_MS;
    this.workerFactory =
      options.workerFactory === undefined
        ? typeof Worker === 'undefined'
          ? null
          : createBrowserWorker
        : options.workerFactory;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new Error('Worker timeout must be a positive finite duration.');
    }
  }

  execute(
    functionId: LocalFunctionId,
    input: unknown,
    options: ExecuteOptions = {}
  ): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const task: PendingTask = {
        id: this.nextTaskId,
        functionId,
        input,
        resolve,
        reject,
        replan: options.replan
      };
      this.nextTaskId += 1;

      if (!this.workerFactory) {
        void this.rejectAfterReplan(
          task,
          'worker-error',
          new Error(
            'Web Workers are unavailable; refusing inline computation to keep the UI responsive.'
          )
        );
        return;
      }

      this.queue.push(task);
      this.pump();
    });
  }

  dispose(): void {
    for (const slot of this.slots) {
      if (slot.task?.timeout) clearTimeout(slot.task.timeout);
      slot.worker.terminate();
      if (slot.task) {
        void this.rejectAfterReplan(
          slot.task,
          'worker-error',
          new Error('Runtime pool was disposed before the task completed.')
        );
      }
    }
    this.slots.clear();
    for (const task of this.queue.splice(0)) {
      void this.rejectAfterReplan(
        task,
        'worker-error',
        new Error('Runtime pool was disposed before the task started.')
      );
    }
  }

  private pump(): void {
    while (this.queue.length > 0) {
      let slot = [...this.slots].find((candidate) => !candidate.task);
      if (!slot && this.slots.size < this.maxWorkers) {
        try {
          slot = this.createSlot();
        } catch (error) {
          const task = this.queue.shift();
          if (task) void this.rejectAfterReplan(task, 'worker-error', error);
          continue;
        }
      }
      if (!slot) return;

      const task = this.queue.shift();
      if (!task) return;
      slot.task = task;
      const activeSlot = slot;
      task.timeout = setTimeout(() => {
        this.failSlot(
          activeSlot,
          'timeout',
          new Error(`Local function exceeded the ${this.timeoutMs} ms worker timeout.`)
        );
      }, this.timeoutMs);
      try {
        slot.worker.postMessage({
          id: task.id,
          functionId: task.functionId,
          input: task.input
        });
      } catch (error) {
        this.failSlot(slot, 'worker-error', error);
      }
    }
  }

  private createSlot(): WorkerSlot {
    const worker = this.workerFactory!();
    const slot: WorkerSlot = { worker };
    worker.onmessage = (event) => {
      const task = slot.task;
      if (!task) return;
      const response = event.data as RuntimeWorkerResponse;
      if (response.id !== task.id) {
        this.failSlot(
          slot,
          'worker-error',
          new Error('Worker returned an unexpected task id.')
        );
        return;
      }
      if (!response.ok) {
        this.failSlot(slot, 'worker-error', new Error(response.error));
        return;
      }
      if (task.timeout) clearTimeout(task.timeout);
      slot.task = undefined;
      task.resolve(response.output as Record<string, unknown>);
      this.pump();
    };
    worker.onerror = (event) => {
      event.preventDefault();
      this.failSlot(slot, 'worker-error', new Error('Local worker execution failed.'));
    };
    this.slots.add(slot);
    return slot;
  }

  private failSlot(slot: WorkerSlot, kind: RuntimeFailureKind, error: unknown): void {
    const task = slot.task;
    if (task?.timeout) clearTimeout(task.timeout);
    slot.worker.terminate();
    this.slots.delete(slot);
    if (task) void this.rejectAfterReplan(task, kind, error);
    this.pump();
  }

  private async rejectAfterReplan(
    task: PendingTask,
    kind: RuntimeFailureKind,
    error: unknown
  ): Promise<void> {
    const message = error instanceof Error ? error.message : 'Local computation failed.';
    const failure: RuntimeFailure = {
      kind,
      functionId: task.functionId,
      message
    };
    let replannedDecision: ExecutionDecision | null = task.replan
      ? null
      : {
          route: 'BLOCKED',
          reason:
            'Fail closed: no replan handler is available after local execution failure.',
          transforms: []
        };
    try {
      if (task.replan) replannedDecision = await task.replan(failure);
    } catch (replanError) {
      task.reject(
        new LocalRuntimeError(
          'Local execution failed and replanning also failed.',
          failure,
          null,
          { cause: new AggregateError([error, replanError]) }
        )
      );
      return;
    }
    task.reject(
      new LocalRuntimeError(
        `Local execution failed (${kind}); the route was replanned.`,
        failure,
        replannedDecision,
        { cause: error }
      )
    );
  }
}

let defaultPool: LocalRuntimePool | undefined;

function getDefaultPool(): LocalRuntimePool {
  defaultPool ??= new LocalRuntimePool();
  return defaultPool;
}

export function executeLocalFunction(
  functionId: LocalFunctionId,
  input: unknown,
  options?: ExecuteOptions
): Promise<Record<string, unknown>> {
  return getDefaultPool().execute(functionId, input, options);
}

export interface LocalRuntimeStatus {
  readonly workerPoolReady: boolean;
  readonly maxWorkers: number;
  readonly timeoutMs: number;
  readonly workersSupported: boolean;
}

export function getRuntimeStatus(): LocalRuntimeStatus {
  const pool = getDefaultPool();
  return {
    workerPoolReady: true,
    maxWorkers: pool.maxWorkers,
    timeoutMs: pool.timeoutMs,
    workersSupported: typeof Worker !== 'undefined'
  };
}
