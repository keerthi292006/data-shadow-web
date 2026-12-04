import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';
import {
  OFFLINE_QUEUE_CHANGED_EVENT,
  OFFLINE_QUEUE_SYNC_TAG,
  getOfflineQueueJobs,
  processOfflineQueue
} from './queue';
import { checkPayloadGuard } from '../guard';
import { verifyPolicyProof } from '../guard/policy';

declare const __WB_MANIFEST: Array<{
  readonly url: string;
  readonly revision: string | null;
}>;

interface PayloadFetchEvent {
  readonly request: Request;
  respondWith(response: Promise<Response> | Response): void;
}

interface ExtendableWorkerEvent {
  waitUntil(promise: Promise<unknown>): void;
}

interface SyncWorkerEvent extends ExtendableWorkerEvent {
  readonly tag: string;
}

interface WorkerClient {
  postMessage(message: unknown): void;
}

interface WorkerSyncManager {
  register(tag: string): Promise<void>;
}

interface ServiceWorkerRuntime {
  addEventListener(type: 'fetch', listener: (event: PayloadFetchEvent) => void): void;
  addEventListener(
    type: 'install',
    listener: (event: ExtendableWorkerEvent) => void
  ): void;
  addEventListener(type: 'sync', listener: (event: SyncWorkerEvent) => void): void;
  readonly clients: {
    matchAll(options: {
      readonly type: 'window';
      readonly includeUncontrolled: true;
    }): Promise<readonly WorkerClient[]>;
  };
  readonly registration: { readonly sync?: WorkerSyncManager };
  skipWaiting(): Promise<void>;
}

const worker = globalThis as unknown as ServiceWorkerRuntime;

precacheAndRoute(__WB_MANIFEST);
cleanupOutdatedCaches();
clientsClaim();

worker.addEventListener('install', (event) => {
  event.waitUntil(worker.skipWaiting());
});

worker.addEventListener('fetch', (event: PayloadFetchEvent) => {
  if (!['POST', 'PUT', 'PATCH'].includes(event.request.method.toUpperCase())) {
    return;
  }
  event.respondWith(
    event.request
      .clone()
      .text()
      .then(async (body: string) => {
        const headers = event.request.headers;
        const featureId = headers.get('X-Datashadow-Feature') ?? undefined;
        const consent = headers.get('X-Datashadow-Consent') === 'true';
        const policyProof = headers.get('X-Datashadow-Policy-Proof') ?? undefined;
        try {
          if (!policyProof) throw new Error('missing-policy-proof');
          await verifyPolicyProof(policyProof);
          checkPayloadGuard({
            url: event.request.url,
            method: event.request.method,
            body,
            featureId,
            consent,
            policyProof,
            headers
          });
        } catch {
          return new Response(JSON.stringify({ error: 'payload-blocked' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return globalThis.fetch(event.request);
      })
      .catch(
        () =>
          new Response(JSON.stringify({ error: 'payload-blocked' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' }
          })
      )
  );
});

worker.addEventListener('sync', (event) => {
  if (event.tag !== OFFLINE_QUEUE_SYNC_TAG) return;
  event.waitUntil(
    (async () => {
      await processOfflineQueue();
      const clients = await worker.clients.matchAll({
        type: 'window',
        includeUncontrolled: true
      });
      clients.forEach((client) => client.postMessage(OFFLINE_QUEUE_CHANGED_EVENT));
      const pending = (await getOfflineQueueJobs()).some(
        (job) => job.state === 'pending'
      );
      if (pending) await worker.registration.sync?.register(OFFLINE_QUEUE_SYNC_TAG);
    })()
  );
});
