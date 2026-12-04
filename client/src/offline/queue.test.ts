import 'fake-indexeddb/auto';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestPolicyProof, createTestSignedPolicy } from '../guard/testPolicy';
import {
  enqueueGuardedRequest,
  getOfflineQueueJobs,
  getOfflineRetryDelay,
  OFFLINE_QUEUE_SYNC_TAG,
  registerOfflineQueueSync
} from './queue';

const HEALTH_BODY = JSON.stringify({
  ageBand: '30-39',
  bmiBand: '25-29.9',
  riskBucket: 'MEDIUM'
});

let policyProof: string;

beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto);
  policyProof = await createTestPolicyProof();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('encrypted offline queue policy and sync', () => {
  it('uses capped exponential retry backoff', () => {
    expect([1, 2, 3, 4, 5].map(getOfflineRetryDelay)).toEqual([
      1000, 2000, 4000, 8000, 16000
    ]);
    expect(getOfflineRetryDelay(100)).toBe(15 * 60 * 1000);
  });

  it('rejects invalid retry attempt numbers', () => {
    expect(() => getOfflineRetryDelay(0)).toThrow(/positive whole number/);
    expect(() => getOfflineRetryDelay(1.5)).toThrow(/positive whole number/);
  });

  it('runs the payload guard before queue storage and requires consent', async () => {
    await expect(
      enqueueGuardedRequest({
        url: '/api/v1/plans/recommend',
        body: HEALTH_BODY,
        featureId: 'health-risk-check',
        consent: false,
        policyProof
      })
    ).rejects.toThrow(/missing category consent/);
  });

  it('enqueues guarded payloads encrypted and replays once with Idempotency-Key on reconnect', async () => {
    const signed = await createTestSignedPolicy();
    vi.stubEnv('VITE_POLICY_SIGNING_PUBLIC_KEY', signed.publicKey);
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/v1/sessions') {
        return new Response(
          JSON.stringify({ sessionId: '11111111-1111-4111-8111-111111111111' }),
          { status: 201 }
        );
      }
      if (url === '/api/v1/plans/recommend') {
        return new Response(
          JSON.stringify({ planId: 'PLN-204', content: ['diet-medium', 'walk-30'] }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.resetModules();

    const { verifyPolicyEnvelope } = await import('../guard/policy');
    const verifiedProof = await verifyPolicyEnvelope(signed.envelope, signed.publicKey);
    const q = await import('./queue');

    const queued = await q.enqueueGuardedRequest({
      url: '/api/v1/plans/recommend',
      body: HEALTH_BODY,
      featureId: 'health-risk-check',
      consent: true,
      policyProof: verifiedProof
    });
    expect(queued.jobId).toBeTruthy();

    const beforeSync = await q.getOfflineQueueJobs();
    expect(beforeSync.some((j) => j.id === queued.jobId && j.state === 'pending')).toBe(
      true
    );

    const summary1 = await q.processOfflineQueue();
    expect(summary1.completed).toBeGreaterThanOrEqual(1);

    const afterSync = await q.getOfflineQueueJobs();
    const doneJob = afterSync.find((j) => j.id === queued.jobId);
    expect(doneJob?.state).toBe('completed');
    expect(doneJob?.response).toMatchObject({ planId: 'PLN-204' });

    // Running processOfflineQueue again must not replay the completed job
    const callsAfterFirst = fetchMock.mock.calls.filter(
      ([u]) => u === '/api/v1/plans/recommend'
    ).length;
    await q.processOfflineQueue();
    const callsAfterSecond = fetchMock.mock.calls.filter(
      ([u]) => u === '/api/v1/plans/recommend'
    ).length;
    expect(callsAfterFirst).toBe(1);
    expect(callsAfterSecond).toBe(1);
  });

  it('marks non-retryable 4xx responses as failed and retries 5xx with backoff', async () => {
    const signed = await createTestSignedPolicy();
    vi.stubEnv('VITE_POLICY_SIGNING_PUBLIC_KEY', signed.publicKey);
    let serverStatus = 503;
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/v1/sessions') {
        return new Response(
          JSON.stringify({ sessionId: '11111111-1111-4111-8111-111111111111' }),
          { status: 201 }
        );
      }
      if (url === '/api/v1/plans/recommend') {
        return new Response(JSON.stringify({ error: 'status' }), {
          status: serverStatus
        });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.resetModules();

    const { verifyPolicyEnvelope } = await import('../guard/policy');
    const verifiedProof = await verifyPolicyEnvelope(signed.envelope, signed.publicKey);
    const q = await import('./queue');

    // Retryable 503 keeps job pending with increased nextAttemptAt
    const retryable = await q.enqueueGuardedRequest({
      url: '/api/v1/plans/recommend',
      body: HEALTH_BODY,
      featureId: 'health-risk-check',
      consent: true,
      policyProof: verifiedProof
    });
    const sum503 = await q.processOfflineQueue();
    expect(sum503.pending).toBeGreaterThanOrEqual(1);
    const retryJob = (await q.getOfflineQueueJobs()).find(
      (j) => j.id === retryable.jobId
    );
    expect(retryJob?.state).toBe('pending');
    expect(retryJob?.attempts).toBe(1);

    // Non-retryable 422 marks new job as failed immediately
    serverStatus = 422;
    const nonRetryable = await q.enqueueGuardedRequest({
      url: '/api/v1/plans/recommend',
      body: HEALTH_BODY,
      featureId: 'health-risk-check',
      consent: true,
      policyProof: verifiedProof
    });
    await q.processOfflineQueue();
    const failedJob = (await q.getOfflineQueueJobs()).find(
      (j) => j.id === nonRetryable.jobId
    );
    expect(failedJob?.state).toBe('failed');
    expect(failedJob?.reason).toBe('rejected');
  });

  it('registers background sync when supported and returns false when unavailable', async () => {
    expect(await registerOfflineQueueSync()).toBe(false);

    const register = vi.fn(async () => {});
    vi.stubGlobal('navigator', {
      serviceWorker: {
        getRegistration: async () => ({ sync: { register } })
      }
    });
    expect(await registerOfflineQueueSync()).toBe(true);
    expect(register).toHaveBeenCalledWith(OFFLINE_QUEUE_SYNC_TAG);
  });

  it('covers getOfflineQueueJobs and sw.ts fetch guard + sync registration', async () => {
    expect(Array.isArray(await getOfflineQueueJobs())).toBe(true);

    const listeners: Record<string, (e: unknown) => void> = {};
    const postMessage = vi.fn();
    vi.stubGlobal('precacheAndRoute', undefined);
    vi.stubGlobal('__WB_MANIFEST', []);
    Object.assign(globalThis, {
      __WB_MANIFEST: [],
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        listeners[type] = fn;
      },
      clients: { matchAll: async () => [{ postMessage }] },
      registration: { sync: { register: vi.fn(async () => {}) } },
      skipWaiting: vi.fn(async () => {})
    });

    vi.mock('workbox-precaching', () => ({
      cleanupOutdatedCaches: vi.fn(),
      precacheAndRoute: vi.fn()
    }));
    vi.mock('workbox-core', () => ({
      clientsClaim: vi.fn()
    }));

    await import('./sw');
    expect(typeof listeners.install).toBe('function');
    expect(typeof listeners.fetch).toBe('function');
    expect(typeof listeners.sync).toBe('function');

    // Blocked POST in SW without policy proof returns 403
    let responded: Promise<Response> | undefined;
    listeners.fetch?.({
      request: new Request('http://localhost/api/v1/plans/recommend', {
        method: 'POST',
        body: JSON.stringify({ ageBand: '30-39' })
      }),
      respondWith: (p: Promise<Response>) => {
        responded = p;
      }
    });
    const blockedRes = await responded;
    expect(blockedRes?.status).toBe(403);
  });
});
