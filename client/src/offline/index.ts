export {
  enqueueGuardedRequest,
  getOfflineQueueJobs,
  getOfflineRetryDelay,
  processOfflineQueue,
  registerOfflineQueueSync,
  OFFLINE_QUEUE_CHANGED_EVENT,
  OFFLINE_QUEUE_MAX_ATTEMPTS,
  OFFLINE_QUEUE_SYNC_TAG,
  OFFLINE_QUEUE_TTL_MS,
  type OfflineQueueJob,
  type OfflineQueueState,
  type QueueEnqueueResult,
  type QueueSyncSummary
} from './queue';

export interface OfflineStatus {
  readonly online: boolean;
}

export function getOfflineStatus(): OfflineStatus {
  return { online: typeof navigator !== 'undefined' ? navigator.onLine : true };
}

export async function registerPayloadGuardServiceWorker(): Promise<void> {
  if (!('serviceWorker' in navigator)) {
    return;
  }
  if (import.meta.env.DEV) {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations.map((registration) => registration.unregister()));
    return;
  }
  await navigator.serviceWorker.register('/sw.js', { scope: '/', type: 'module' });
}
