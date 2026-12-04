import { describe, expect, it } from 'vitest';
import { guardedFetch } from './guard';
import { getOfflineStatus } from './offline';
import { getRuntimeStatus } from './runtime';

describe('Step 0 client scaffold smoke tests', () => {
  it('blocks non-API paths in guardedFetch skeleton', async () => {
    await expect(guardedFetch('https://example.com/leak')).rejects.toThrow(
      /Payload guard blocked/
    );
  });

  it('exposes runtime and offline module status', () => {
    expect(getRuntimeStatus()).toMatchObject({
      workerPoolReady: true,
      timeoutMs: 2000
    });
    expect(typeof getOfflineStatus().online).toBe('boolean');
  });
});
