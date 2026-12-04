import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  ageBandFor,
  bmiBandFor,
  computeBmiBudget,
  computeHealthRisk,
  computeLoanEligibility,
  dispatchLocalFunction,
  dtiBandFor,
  fullYears,
  incomeBandFor,
  isLocalFunctionId,
  riskBucketFor
} from './functions';
import {
  getRuntimeStatus,
  LocalRuntimePool,
  RUNTIME_TIMEOUT_MS,
  type RuntimeWorker,
  type RuntimeWorkerRequest,
  type RuntimeWorkerResponse,
  workerPoolSize
} from './index';
import {
  calculateBmiValue,
  calculateEmiValue,
  emiFallback,
  getNumericBackend
} from './numeric';

vi.mock('../guard', async (importOriginal) => {
  const guard = await importOriginal<typeof import('../guard')>();
  const wasmPath = resolve(process.cwd(), 'src/runtime/wasm/numeric.wasm');
  return {
    ...guard,
    guardedFetch: vi.fn(
      async (input: string, init?: Parameters<typeof guard.guardedFetch>[1]) => {
        if (input === '/src/runtime/wasm/numeric.wasm') {
          const bytes = Uint8Array.from(await readFile(wasmPath)).buffer;
          return {
            ok: true,
            arrayBuffer: async () => bytes
          } as Response;
        }
        return guard.guardedFetch(input, init);
      }
    )
  };
});

class FakeWorker implements RuntimeWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  readonly requests: RuntimeWorkerRequest[] = [];

  constructor(private readonly responds = true) {}

  postMessage(message: RuntimeWorkerRequest): void {
    this.requests.push(message);
    if (this.responds) {
      queueMicrotask(() => {
        const response: RuntimeWorkerResponse = {
          id: message.id,
          ok: true,
          output: { taskId: message.id }
        };
        this.onmessage?.(new MessageEvent('message', { data: response }));
      });
    }
  }

  terminate(): void {}
}

class DispatchingFakeWorker implements RuntimeWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;

  postMessage(message: RuntimeWorkerRequest): void {
    void dispatchLocalFunction(message.functionId, message.input).then((output) => {
      const response: RuntimeWorkerResponse = {
        id: message.id,
        ok: true,
        output
      };
      this.onmessage?.(new MessageEvent('message', { data: response }));
    });
  }

  terminate(): void {}
}

const HEALTH_EXAMPLE = {
  dob: '1991-04-12',
  weightKg: 78,
  heightCm: 168,
  bp: '138/88',
  conditions: ['type-2 diabetes'],
  today: '2026-04-12'
};

const LOAN_BASE = {
  dob: '2000-12-03',
  pan: 'ABCDE1234F',
  monthlyIncome: 50_000,
  existingEmis: 10_000,
  requestedLoanAmount: 500_000,
  tenureMonths: 36,
  bankStatementSummary: 20_000,
  today: '2026-12-03'
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('TRD 5.4 Local Runtime', () => {
  it('sizes the worker pool to max(1, cores - 1)', () => {
    expect(workerPoolSize(undefined)).toBe(1);
    expect(workerPoolSize(1)).toBe(1);
    expect(workerPoolSize(2)).toBe(1);
    expect(workerPoolSize(8)).toBe(7);
  });

  it('runs concurrent jobs with no more workers than the computed pool size', async () => {
    const workers: FakeWorker[] = [];
    const pool = new LocalRuntimePool({
      hardwareConcurrency: 4,
      workerFactory: () => {
        const worker = new FakeWorker();
        workers.push(worker);
        return worker;
      }
    });

    const results = await Promise.all(
      Array.from({ length: 7 }, () =>
        pool.execute('computeBmiBudget', { weightKg: 70, heightCm: 175 })
      )
    );

    expect(pool.maxWorkers).toBe(3);
    expect(workers).toHaveLength(3);
    expect(results).toHaveLength(7);
    pool.dispose();
  });

  it('runs the sensitive-text fallback through the worker dispatch path', async () => {
    const pool = new LocalRuntimePool({
      hardwareConcurrency: 2,
      workerFactory: () => new DispatchingFakeWorker()
    });

    await expect(
      pool.execute('detectSensitiveText', {
        fieldName: 'notes',
        text: 'History includes asthma.'
      })
    ).resolves.toEqual({
      candidate: { level: 'L3', category: 'health', confidence: 0.9 }
    });
    pool.dispose();
  });

  it('times out a worker task at 2 seconds and invokes replanning', async () => {
    vi.useFakeTimers();
    const worker = new FakeWorker(false);
    const decision = {
      route: 'BLOCKED' as const,
      reason: 'Worker timeout; do not send raw input.',
      transforms: []
    };
    const replan = vi.fn(() => decision);
    const pool = new LocalRuntimePool({
      hardwareConcurrency: 2,
      workerFactory: () => worker
    });

    const execution = pool.execute(
      'computeBmiBudget',
      { weightKg: 70, heightCm: 175 },
      { replan }
    );
    expect(pool.timeoutMs).toBe(RUNTIME_TIMEOUT_MS);
    const rejection = expect(execution).rejects.toMatchObject({
      failure: { kind: 'timeout', functionId: 'computeBmiBudget' },
      replannedDecision: decision
    });
    await vi.advanceTimersByTimeAsync(2_000);
    await rejection;
    expect(replan).toHaveBeenCalledOnce();
    pool.dispose();
  });

  it('fails closed instead of computing on the UI thread when workers are unavailable', async () => {
    const pool = new LocalRuntimePool({
      hardwareConcurrency: 1,
      workerFactory: null
    });
    const replannedDecision = {
      route: 'BLOCKED' as const,
      reason: 'Workers are unavailable; local execution is blocked.',
      transforms: []
    };

    await expect(
      pool.execute(
        'computeBmiBudget',
        { weightKg: 70, heightCm: 175 },
        { replan: () => replannedDecision }
      )
    ).rejects.toMatchObject({
      failure: { kind: 'worker-error' },
      replannedDecision
    });
  });

  it('computes health outputs from local inputs and matches the TRD worked example', async () => {
    const result = await computeHealthRisk(HEALTH_EXAMPLE);
    expect(result).toEqual({
      age: 35,
      ageBand: '30-39',
      bmi: 27.6,
      bmiBand: '25-29.9',
      riskScore: 0.62,
      riskBucket: 'MEDIUM'
    });
  });

  it('computes the BMI and budget locally without returning raw input fields', async () => {
    const result = await computeBmiBudget({
      weightKg: 70,
      heightCm: 175,
      monthlyIncome: 80_000,
      monthlyExpenses: 50_000
    });
    expect(result).toEqual({
      bmi: 22.9,
      bmiBand: '18.5-24.9',
      budgetRatio: 0.625,
      monthlySurplus: 30_000
    });
    expect(Object.keys(result)).not.toContain('monthlyIncome');
  });

  it('computes loan eligibility using PAN, age, DTI, EMI and bank-summary checks', async () => {
    const result = await computeLoanEligibility(LOAN_BASE);
    expect(result.panValid).toBe(true);
    expect(result.age).toBe(26);
    expect(result.incomeBand).toBe('50K-1L');
    expect(result.dtiBand).toBe('MODERATE');
    expect(result.indicativeEmi).toBeCloseTo(16_607, 0);
    expect(result.eligible).toBe(true);
  });

  it('keeps compute work under 500 ms and yields the event loop within 100 ms', async () => {
    const start = performance.now();
    const uiYield = new Promise<number>((resolve) => {
      setTimeout(() => resolve(performance.now() - start), 0);
    });
    await Promise.all([
      computeHealthRisk(HEALTH_EXAMPLE),
      computeLoanEligibility(LOAN_BASE),
      computeBmiBudget({ weightKg: 70, heightCm: 175 })
    ]);
    const computeMs = performance.now() - start;
    console.log(`[Local compute latency] combined=${computeMs.toFixed(3)}ms`);
    expect(await uiYield).toBeLessThan(100);
    expect(computeMs).toBeLessThan(500);
    expect(getNumericBackend()).toBe('wasm');
  });

  it('rejects worker failures with an explicit re-plan result', async () => {
    const worker: RuntimeWorker = {
      onmessage: null,
      onerror: null,
      postMessage() {
        queueMicrotask(() => {
          this.onerror?.(new ErrorEvent('error'));
        });
      },
      terminate() {}
    };
    const replannedDecision = {
      route: 'BLOCKED' as const,
      reason: 'Worker failed; execution is blocked.',
      transforms: []
    };
    const pool = new LocalRuntimePool({
      hardwareConcurrency: 2,
      workerFactory: () => worker
    });
    await expect(
      pool.execute(
        'computeBmiBudget',
        { weightKg: 70, heightCm: 175 },
        { replan: () => replannedDecision }
      )
    ).rejects.toMatchObject({ replannedDecision });
    pool.dispose();
  });

  it('fails closed with a blocked decision if no replanning callback is supplied', async () => {
    const worker: RuntimeWorker = {
      onmessage: null,
      onerror: null,
      postMessage() {
        queueMicrotask(() => this.onerror?.(new ErrorEvent('error')));
      },
      terminate() {}
    };
    const pool = new LocalRuntimePool({
      hardwareConcurrency: 2,
      workerFactory: () => worker
    });

    await expect(
      pool.execute('computeBmiBudget', { weightKg: 70, heightCm: 175 })
    ).rejects.toMatchObject({
      replannedDecision: {
        route: 'BLOCKED',
        transforms: []
      }
    });
    pool.dispose();
  });

  it('covers worker pool lifecycle: getRuntimeStatus, dispose active/queued, bad id, ok=false, postMessage/replan throws', async () => {
    expect(getRuntimeStatus()).toMatchObject({
      workerPoolReady: true,
      timeoutMs: RUNTIME_TIMEOUT_MS
    });
    expect(() => new LocalRuntimePool({ timeoutMs: 0 })).toThrow(/positive finite/);

    // Disposing active + queued tasks
    const slowPool = new LocalRuntimePool({
      hardwareConcurrency: 2,
      workerFactory: () => new FakeWorker(false)
    });
    const activeExec = slowPool.execute('computeBmiBudget', {
      weightKg: 70,
      heightCm: 175
    });
    const queuedExec = slowPool.execute('computeBmiBudget', {
      weightKg: 70,
      heightCm: 175
    });
    slowPool.dispose();
    await expect(activeExec).rejects.toMatchObject({ failure: { kind: 'worker-error' } });
    await expect(queuedExec).rejects.toMatchObject({ failure: { kind: 'worker-error' } });

    // Worker returns mismatched task id
    const badIdPool = new LocalRuntimePool({
      hardwareConcurrency: 2,
      workerFactory: () => ({
        onmessage: null,
        onerror: null,
        postMessage(req) {
          queueMicrotask(() =>
            this.onmessage?.(
              new MessageEvent('message', {
                data: { id: req.id + 99, ok: true, output: {} }
              })
            )
          );
        },
        terminate() {}
      })
    });
    await expect(
      badIdPool.execute('computeBmiBudget', { weightKg: 70, heightCm: 175 })
    ).rejects.toMatchObject({ failure: { kind: 'worker-error' } });
    badIdPool.dispose();

    // Worker returns ok=false
    const failResPool = new LocalRuntimePool({
      hardwareConcurrency: 2,
      workerFactory: () => ({
        onmessage: null,
        onerror: null,
        postMessage(req) {
          queueMicrotask(() =>
            this.onmessage?.(
              new MessageEvent('message', {
                data: { id: req.id, ok: false, error: 'boom' }
              })
            )
          );
        },
        terminate() {}
      })
    });
    await expect(
      failResPool.execute('computeBmiBudget', { weightKg: 70, heightCm: 175 })
    ).rejects.toMatchObject({ failure: { message: 'boom' } });
    failResPool.dispose();

    // postMessage throws & replan throws -> AggregateError
    const throwPostPool = new LocalRuntimePool({
      hardwareConcurrency: 2,
      workerFactory: () => ({
        onmessage: null,
        onerror: null,
        postMessage() {
          throw new Error('post failed');
        },
        terminate() {}
      })
    });
    await expect(
      throwPostPool.execute(
        'computeBmiBudget',
        { weightKg: 70, heightCm: 175 },
        {
          replan: () => {
            throw new Error('replan failed');
          }
        }
      )
    ).rejects.toMatchObject({ replannedDecision: null });
    throwPostPool.dispose();

    // workerFactory throws
    const throwFactoryPool = new LocalRuntimePool({
      hardwareConcurrency: 2,
      workerFactory: () => {
        throw new Error('spawn failed');
      }
    });
    await expect(
      throwFactoryPool.execute('computeBmiBudget', { weightKg: 70, heightCm: 175 })
    ).rejects.toMatchObject({ failure: { kind: 'worker-error' } });
  });

  it('covers worker.ts message handler directly for success and failure paths', async () => {
    const listeners: Array<(event: MessageEvent<RuntimeWorkerRequest>) => void> = [];
    const posted: RuntimeWorkerResponse[] = [];
    vi.stubGlobal('self', {
      addEventListener: (
        _type: string,
        fn: (event: MessageEvent<RuntimeWorkerRequest>) => void
      ) => {
        listeners.push(fn);
      },
      postMessage: (msg: RuntimeWorkerResponse) => {
        posted.push(msg);
      }
    });
    vi.resetModules();
    await import('./worker');

    expect(listeners).toHaveLength(1);
    listeners[0]!({
      data: {
        id: 1,
        functionId: 'computeBmiBudget',
        input: { weightKg: 70, heightCm: 175 }
      }
    } as MessageEvent<RuntimeWorkerRequest>);
    listeners[0]!({
      data: { id: 2, functionId: 'unknownFn', input: {} }
    } as MessageEvent<RuntimeWorkerRequest>);
    await new Promise((r) => setTimeout(r, 20));

    expect(posted.find((m) => m.id === 1)?.ok).toBe(true);
    expect(posted.find((m) => m.id === 2)).toMatchObject({ id: 2, ok: false });
  });

  it('covers local function bands, error validation, and numeric edge cases', async () => {
    expect(isLocalFunctionId('computeHealthRisk')).toBe(true);
    expect(isLocalFunctionId('invalid')).toBe(false);
    await expect(dispatchLocalFunction('invalid', {})).rejects.toThrow(
      /Unknown local function/
    );

    expect(() => fullYears('1991/04/12', '2026-04-12')).toThrow(/YYYY-MM-DD/);
    expect(() => fullYears('1991-02-30', '2026-04-12')).toThrow(/calendar date/);
    expect(() => fullYears('2030-01-01', '2026-04-12')).toThrow(/future/);
    expect(fullYears('1991-12-20', '2026-04-12')).toBe(34);

    expect(ageBandFor(25)).toBe('18-29');
    expect(ageBandFor(45)).toBe('40-49');
    expect(ageBandFor(55)).toBe('50-59');
    expect(ageBandFor(65)).toBe('60+');
    expect(() => ageBandFor(-1)).toThrow();

    expect(bmiBandFor(17)).toBe('<18.5');
    expect(bmiBandFor(32)).toBe('30+');
    expect(() => bmiBandFor(0)).toThrow();

    expect(riskBucketFor(0.2)).toBe('LOW');
    expect(riskBucketFor(0.8)).toBe('HIGH');
    expect(() => riskBucketFor(1.5)).toThrow();

    expect(incomeBandFor(20_000)).toBe('<25K');
    expect(incomeBandFor(30_000)).toBe('25K-50K');
    expect(incomeBandFor(150_000)).toBe('1L-2L');
    expect(incomeBandFor(250_000)).toBe('2L+');
    expect(() => incomeBandFor(-1)).toThrow();

    expect(dtiBandFor(0.1)).toBe('LOW');
    expect(dtiBandFor(0.4)).toBe('ELEVATED');
    expect(dtiBandFor(0.6)).toBe('HIGH');
    expect(() => dtiBandFor(-0.1)).toThrow();

    await expect(
      computeHealthRisk({ ...HEALTH_EXAMPLE, dob: '2015-01-01' })
    ).rejects.toThrow(/18 or older/);
    await expect(computeHealthRisk({ ...HEALTH_EXAMPLE, bp: 'bad' })).rejects.toThrow(
      /systolic\/diastolic/
    );
    await expect(computeHealthRisk({ ...HEALTH_EXAMPLE, bp: '0/80' })).rejects.toThrow(
      /positive/
    );
    await expect(
      computeHealthRisk({ ...HEALTH_EXAMPLE, conditions: ['asthma', 'asthma'] })
    ).rejects.toThrow();

    const highRisk = await computeHealthRisk({
      dob: '1960-01-01',
      weightKg: 95,
      heightCm: 165,
      bp: '150/95',
      conditions: ['heart-disease'],
      today: '2026-04-12'
    });
    expect(highRisk.riskBucket).toBe('HIGH');

    const zeroIncomeLoan = await computeLoanEligibility({
      ...LOAN_BASE,
      monthlyIncome: 0,
      requestedLoanAmount: 0
    });
    expect(zeroIncomeLoan.eligible).toBe(false);
    expect(zeroIncomeLoan.dti).toBe(1);

    const bmiNoIncome = await computeBmiBudget({ weightKg: 70, heightCm: 175 });
    expect(bmiNoIncome.budgetRatio).toBeNull();
    expect(bmiNoIncome.monthlySurplus).toBeNull();

    expect(emiFallback(0, 0.12, 12)).toBe(0);
    expect(emiFallback(12_000, 0, 12)).toBe(1_000);
    await expect(calculateBmiValue(-10, 170)).rejects.toThrow(/invalid result/);
    await expect(calculateEmiValue(-1000, 0.12, 12)).rejects.toThrow(/invalid result/);
  });
});
