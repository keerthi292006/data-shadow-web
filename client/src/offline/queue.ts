import Dexie, { type Table } from 'dexie';
import { checkPayloadGuard, guardedFetch } from '../guard';
import {
  isVerifiedPolicyProof,
  verifyPolicyProof,
  type VerifiedPolicyProof
} from '../guard/policy';
import type { AuditRequestContext } from '../reconstruct';

export const OFFLINE_QUEUE_SYNC_TAG = 'datashadow-offline-queue';
export const OFFLINE_QUEUE_TTL_MS = 24 * 60 * 60 * 1000;
export const OFFLINE_QUEUE_MAX_ATTEMPTS = 5;
export const OFFLINE_QUEUE_CHANGED_EVENT = 'datashadow-offline-queue-changed';

const RETRY_BASE_MS = 1000;
const RETRY_MAX_MS = 15 * 60 * 1000;
const TERMINAL_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const LEASE_MS = 60 * 1000;

export type OfflineQueueState = 'pending' | 'completed' | 'expired' | 'failed';

interface SealedValue {
  readonly algorithm: 'AES-GCM';
  readonly iv: ArrayBuffer;
  readonly ciphertext: ArrayBuffer;
}

interface StoredQueueKey {
  readonly id: 'offline-queue-key';
  readonly key: CryptoKey;
}

interface QueuedRequest {
  readonly url: string;
  readonly body: string;
  readonly featureId: string;
  readonly consent: true;
  readonly policyProof: string;
  readonly idempotencyKey: string;
  readonly sessionId: string | null;
  readonly audit: AuditRequestContext;
}

interface QueueJobRecord {
  readonly id: string;
  readonly featureId: string;
  readonly state: OfflineQueueState;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly expiresAt: number;
  readonly nextAttemptAt: number;
  readonly attempts: number;
  readonly leaseToken: string | null;
  readonly leaseUntil: number | null;
  readonly reason: 'expired' | 'retry-limit' | 'rejected' | 'invalid-payload' | null;
  readonly encryptedRequest: SealedValue | null;
  readonly encryptedResponse: SealedValue | null;
}

export interface OfflineQueueJob {
  readonly id: string;
  readonly featureId: string;
  readonly state: OfflineQueueState;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly expiresAt: number;
  readonly nextAttemptAt: number;
  readonly attempts: number;
  readonly reason: QueueJobRecord['reason'];
  readonly response: Readonly<Record<string, unknown>> | null;
}

export interface QueueOfflineRequest {
  readonly url: string;
  readonly body: string;
  readonly featureId: string;
  readonly consent: boolean;
  readonly policyProof: string;
  readonly audit?: AuditRequestContext;
}

export interface QueueEnqueueResult {
  readonly jobId: string;
  readonly backgroundSyncRegistered: boolean;
}

export interface QueueSyncSummary {
  readonly completed: number;
  readonly failed: number;
  readonly expired: number;
  readonly pending: number;
}

interface BackgroundSyncManager {
  register(tag: string): Promise<void>;
}

interface RegistrationWithSync extends ServiceWorkerRegistration {
  readonly sync?: BackgroundSyncManager;
}

class OfflineQueueDatabase extends Dexie {
  readonly jobs!: Table<QueueJobRecord, string>;
  readonly keys!: Table<StoredQueueKey, string>;

  constructor() {
    super('datashadow-offline-queue-v1');
    this.version(1).stores({
      jobs: 'id, state, expiresAt, nextAttemptAt, updatedAt',
      keys: 'id'
    });
  }
}

const database = new OfflineQueueDatabase();
let queueKeyPromise: Promise<CryptoKey> | undefined;

function notifyQueueChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(OFFLINE_QUEUE_CHANGED_EVENT));
  }
}

async function getQueueKey(): Promise<CryptoKey> {
  queueKeyPromise ??= (async () => {
    if (!globalThis.crypto?.subtle || !globalThis.indexedDB) {
      throw new Error('Encrypted offline storage is unavailable in this browser.');
    }

    const stored = await database.keys.get('offline-queue-key');
    if (stored) {
      if (
        stored.key.extractable ||
        stored.key.algorithm.name !== 'AES-GCM' ||
        !stored.key.usages.includes('encrypt') ||
        !stored.key.usages.includes('decrypt')
      ) {
        throw new Error(
          'Stored offline queue key is invalid; refusing plaintext storage.'
        );
      }
      return stored.key;
    }

    const key = await globalThis.crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
    await database.keys.put({ id: 'offline-queue-key', key });
    return key;
  })().catch((error: unknown) => {
    queueKeyPromise = undefined;
    throw error;
  });
  return queueKeyPromise;
}

async function seal(value: unknown): Promise<SealedValue> {
  const key = await getQueueKey();
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(value));
  const ciphertext = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plaintext
  );
  return { algorithm: 'AES-GCM', iv: iv.buffer, ciphertext };
}

async function unseal<T>(value: SealedValue): Promise<T> {
  const key = await getQueueKey();
  const plaintext = await globalThis.crypto.subtle.decrypt(
    { name: value.algorithm, iv: new Uint8Array(value.iv) },
    key,
    value.ciphertext
  );
  return JSON.parse(new TextDecoder().decode(plaintext)) as T;
}

export function getOfflineRetryDelay(attempt: number): number {
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new Error('Offline retry attempt must be a positive whole number.');
  }
  return Math.min(RETRY_BASE_MS * 2 ** (attempt - 1), RETRY_MAX_MS);
}

export async function registerOfflineQueueSync(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return false;
  }
  let registration: RegistrationWithSync | undefined;
  try {
    registration = (await navigator.serviceWorker.getRegistration()) as
      RegistrationWithSync | undefined;
  } catch {
    return false;
  }
  if (!registration?.sync) return false;

  try {
    await registration.sync.register(OFFLINE_QUEUE_SYNC_TAG);
    return true;
  } catch {
    return false;
  }
}

export async function enqueueGuardedRequest(
  input: QueueOfflineRequest
): Promise<QueueEnqueueResult> {
  const feature = checkPayloadGuard({
    url: input.url,
    method: 'POST',
    body: input.body,
    featureId: input.featureId,
    consent: input.consent,
    policyProof: input.policyProof
  });
  if (!feature || feature.class === 'LOCAL_ONLY' || !feature.queueableOffline) {
    throw new Error('Only an allowed remote feature can be queued.');
  }
  if (input.consent !== true || !feature.remoteEndpoint) {
    throw new Error('Consent is required before an offline request can be queued.');
  }
  if (!isVerifiedPolicyProof(input.policyProof)) {
    throw new Error('A verified signed policy is required before queueing.');
  }

  const id = globalThis.crypto.randomUUID();
  const now = Date.now();
  const request: QueuedRequest = {
    url: input.url,
    body: input.body,
    featureId: feature.id,
    consent: true,
    policyProof: input.policyProof,
    idempotencyKey: id,
    sessionId: null,
    audit: input.audit ?? {}
  };
  await database.jobs.add({
    id,
    featureId: feature.id,
    state: 'pending',
    createdAt: now,
    updatedAt: now,
    expiresAt: now + OFFLINE_QUEUE_TTL_MS,
    nextAttemptAt: now,
    attempts: 0,
    leaseToken: null,
    leaseUntil: null,
    reason: null,
    encryptedRequest: await seal(request),
    encryptedResponse: null
  });

  const backgroundSyncRegistered = await registerOfflineQueueSync();
  notifyQueueChanged();
  return { jobId: id, backgroundSyncRegistered };
}

async function updateExpiredJobs(now: number): Promise<number> {
  const pending = await database.jobs.where('state').equals('pending').toArray();
  let expired = 0;
  for (const job of pending) {
    if (job.expiresAt > now) continue;
    await database.jobs.put({
      ...job,
      state: 'expired',
      updatedAt: now,
      leaseToken: null,
      leaseUntil: null,
      reason: 'expired',
      encryptedRequest: null,
      encryptedResponse: null
    });
    expired += 1;
  }

  const terminalCutoff = now - TERMINAL_RETENTION_MS;
  const oldTerminalJobs = await database.jobs
    .where('updatedAt')
    .below(terminalCutoff)
    .toArray();
  for (const job of oldTerminalJobs) {
    if (job.state !== 'pending') await database.jobs.delete(job.id);
  }
  if (expired > 0) notifyQueueChanged();
  return expired;
}

export async function getOfflineQueueJobs(): Promise<readonly OfflineQueueJob[]> {
  await updateExpiredJobs(Date.now());
  const records = await database.jobs.orderBy('updatedAt').reverse().limit(50).toArray();
  return Promise.all(
    records.map(async (job) => ({
      id: job.id,
      featureId: job.featureId,
      state: job.state,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      expiresAt: job.expiresAt,
      nextAttemptAt: job.nextAttemptAt,
      attempts: job.attempts,
      reason: job.reason,
      response: job.encryptedResponse
        ? await unseal<Readonly<Record<string, unknown>>>(job.encryptedResponse)
        : null
    }))
  );
}

async function claimJob(jobId: string, now: number): Promise<QueueJobRecord | null> {
  return database.transaction('rw', database.jobs, async () => {
    const job = await database.jobs.get(jobId);
    if (
      !job ||
      job.state !== 'pending' ||
      job.expiresAt <= now ||
      job.nextAttemptAt > now ||
      (job.leaseUntil !== null && job.leaseUntil > now)
    ) {
      return null;
    }

    const leaseToken = globalThis.crypto.randomUUID();
    const claimed = {
      ...job,
      attempts: job.attempts + 1,
      leaseToken,
      leaseUntil: now + LEASE_MS,
      updatedAt: now
    };
    await database.jobs.put(claimed);
    return claimed;
  });
}

class QueueResponseError extends Error {
  constructor(
    readonly status: number,
    readonly retryable: boolean
  ) {
    super('Offline queue request failed.');
  }
}

class QueuePayloadError extends Error {
  constructor() {
    super('Offline queue payload could not be verified.');
  }
}

async function persistRequest(
  job: QueueJobRecord,
  request: QueuedRequest
): Promise<void> {
  const encryptedRequest = await seal(request);
  await database.transaction('rw', database.jobs, async () => {
    const current = await database.jobs.get(job.id);
    if (!current || current.leaseToken !== job.leaseToken) return;
    await database.jobs.put({
      ...current,
      encryptedRequest,
      updatedAt: Date.now()
    });
  });
}

async function createSession(request: QueuedRequest): Promise<QueuedRequest> {
  if (request.sessionId) return request;
  const response = await guardedFetch('/api/v1/sessions', { method: 'POST' });
  if (!response.ok) {
    throw new QueueResponseError(
      response.status,
      response.status === 408 || response.status === 429 || response.status >= 500
    );
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new QueuePayloadError();
  }
  if (
    typeof body !== 'object' ||
    body === null ||
    !('sessionId' in body) ||
    typeof body.sessionId !== 'string'
  ) {
    throw new QueuePayloadError();
  }
  return { ...request, sessionId: body.sessionId };
}

async function finishFailure(
  job: QueueJobRecord,
  reason: QueueJobRecord['reason'],
  retryable: boolean
): Promise<void> {
  const now = Date.now();
  await database.transaction('rw', database.jobs, async () => {
    const current = await database.jobs.get(job.id);
    if (!current || current.leaseToken !== job.leaseToken) return;

    if (current.expiresAt <= now) {
      await database.jobs.put({
        ...current,
        state: 'expired',
        updatedAt: now,
        leaseToken: null,
        leaseUntil: null,
        reason: 'expired',
        encryptedRequest: null
      });
      return;
    }

    if (!retryable || current.attempts >= OFFLINE_QUEUE_MAX_ATTEMPTS) {
      await database.jobs.put({
        ...current,
        state: 'failed',
        updatedAt: now,
        leaseToken: null,
        leaseUntil: null,
        reason: current.attempts >= OFFLINE_QUEUE_MAX_ATTEMPTS ? 'retry-limit' : reason,
        encryptedRequest: null
      });
      return;
    }

    await database.jobs.put({
      ...current,
      state: 'pending',
      updatedAt: now,
      nextAttemptAt: now + getOfflineRetryDelay(current.attempts),
      leaseToken: null,
      leaseUntil: null,
      reason: null
    });
  });
  notifyQueueChanged();
}

async function processJob(job: QueueJobRecord): Promise<void> {
  try {
    if (!job.encryptedRequest) throw new QueuePayloadError();
    let request = await unseal<QueuedRequest>(job.encryptedRequest);
    const policyProof: VerifiedPolicyProof = await verifyPolicyProof(request.policyProof);
    request = { ...request, policyProof };
    request = await createSession(request);
    await persistRequest(job, request);

    const headers = new Headers({
      'Content-Type': 'application/json',
      'X-Session-ID': request.sessionId ?? '',
      'Idempotency-Key': request.idempotencyKey
    });
    headers.set('X-Datashadow-Feature', request.featureId);
    headers.set('X-Datashadow-Consent', 'true');
    headers.set('X-Datashadow-Policy-Proof', request.policyProof);
    checkPayloadGuard({
      url: request.url,
      method: 'POST',
      body: request.body,
      featureId: request.featureId,
      consent: request.consent,
      policyProof: request.policyProof,
      headers
    });

    const response = await guardedFetch(request.url, {
      method: 'POST',
      headers,
      body: request.body,
      featureId: request.featureId,
      consent: request.consent,
      policyProof: request.policyProof,
      audit: request.audit
    });
    if (!response.ok) {
      throw new QueueResponseError(
        response.status,
        response.status === 408 || response.status === 429 || response.status >= 500
      );
    }

    let responseBody: unknown;
    try {
      responseBody = await response.json();
    } catch {
      throw new QueuePayloadError();
    }
    if (
      typeof responseBody !== 'object' ||
      responseBody === null ||
      Array.isArray(responseBody)
    ) {
      throw new QueuePayloadError();
    }
    const encryptedResponse = await seal(responseBody);
    await database.transaction('rw', database.jobs, async () => {
      const current = await database.jobs.get(job.id);
      if (!current || current.leaseToken !== job.leaseToken) return;
      await database.jobs.put({
        ...current,
        state: 'completed',
        updatedAt: Date.now(),
        leaseToken: null,
        leaseUntil: null,
        reason: null,
        encryptedRequest: null,
        encryptedResponse
      });
    });
    notifyQueueChanged();
  } catch (error) {
    const responseError = error instanceof QueueResponseError ? error : null;
    const payloadError = error instanceof QueuePayloadError;
    const guardError =
      error instanceof Error && error.message.startsWith('Payload guard blocked:');
    await finishFailure(
      job,
      payloadError || guardError ? 'invalid-payload' : responseError ? 'rejected' : null,
      responseError ? responseError.retryable : !payloadError && !guardError
    );
  }
}

export async function processOfflineQueue(): Promise<QueueSyncSummary> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const expired = await updateExpiredJobs(Date.now());
    const jobs = await database.jobs.where('state').equals('pending').toArray();
    return { completed: 0, failed: 0, expired, pending: jobs.length };
  }

  await updateExpiredJobs(Date.now());
  const pending = await database.jobs.where('state').equals('pending').toArray();
  for (const job of pending) {
    const claimed = await claimJob(job.id, Date.now());
    if (claimed) await processJob(claimed);
  }

  const jobs = await database.jobs.toArray();
  return {
    completed: jobs.filter((job) => job.state === 'completed').length,
    failed: jobs.filter((job) => job.state === 'failed').length,
    expired: jobs.filter((job) => job.state === 'expired').length,
    pending: jobs.filter((job) => job.state === 'pending').length
  };
}
