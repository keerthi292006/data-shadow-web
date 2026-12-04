import 'fake-indexeddb/auto';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  checkPayloadGuard,
  getGuardAuditEvents,
  guardedFetch,
  installGlobalFetchGuard,
  TEST_CANARY_VALUES
} from './index';
import { createTestPolicyProof } from './testPolicy';

let policyProof: string;

beforeAll(async () => {
  policyProof = await createTestPolicyProof();
});

function allowedInput(
  body: unknown,
  extra: Partial<Parameters<typeof checkPayloadGuard>[0]> = {}
) {
  return {
    url: '/api/v1/plans/recommend',
    method: 'POST',
    body: JSON.stringify(body),
    featureId: 'health-risk-check',
    consent: true,
    policyProof,
    ...extra
  };
}

describe('payload guard', () => {
  it('allows only manifest remoteNeeds fields', () => {
    expect(
      checkPayloadGuard(
        allowedInput({ ageBand: '35-44', bmiBand: '25-30', riskBucket: 'medium' })
      )?.id
    ).toBe('health-risk-check');
  });

  it('blocks undeclared and nested keys', () => {
    expect(() => checkPayloadGuard(allowedInput({ dob: '1991-04-12' }))).toThrow(
      /Payload guard blocked/
    );
    expect(() =>
      checkPayloadGuard(allowedInput({ ageBand: { renamed: '35-44' } }))
    ).toThrow(/Payload guard blocked/);
  });

  it('blocks renamed PII by value and encoded PII', () => {
    expect(() => checkPayloadGuard(allowedInput({ ageBand: 'asha@example.in' }))).toThrow(
      /Payload guard blocked/
    );
    expect(() =>
      checkPayloadGuard(allowedInput({ bmiBand: 'asha%40example.in' }))
    ).toThrow(/Payload guard blocked/);
  });

  it('blocks test canaries in allowed fields and encoded query values', () => {
    for (const canary of TEST_CANARY_VALUES) {
      expect(() => checkPayloadGuard(allowedInput({ ageBand: canary }))).toThrow(
        /Payload guard blocked/
      );
      expect(() =>
        checkPayloadGuard({
          url: `/api/v1/plans/recommend?ageBand=${encodeURIComponent(canary)}`,
          method: 'GET',
          featureId: 'health-risk-check',
          consent: true,
          policyProof
        })
      ).toThrow(/Payload guard blocked/);
    }
  });

  it('blocks sensitive query keys and values', () => {
    expect(() =>
      checkPayloadGuard({
        url: '/api/v1/plans/recommend?dob=1991-04-12',
        method: 'GET',
        featureId: 'health-risk-check',
        consent: true,
        policyProof
      })
    ).toThrow(/Payload guard blocked/);
  });

  it('only allows empty anonymous-session bootstrap and session-bound policy reads', () => {
    expect(
      checkPayloadGuard({
        url: '/api/v1/sessions',
        method: 'POST'
      })
    ).toBeNull();
    expect(() =>
      checkPayloadGuard({
        url: '/api/v1/sessions',
        method: 'POST',
        body: '{"raw":"1991-04-12"}'
      })
    ).toThrow(/Payload guard blocked/);
    expect(() =>
      checkPayloadGuard({
        url: '/api/v1/policy',
        method: 'GET'
      })
    ).toThrow(/Payload guard blocked/);
  });

  it('allows only the same-origin numeric WASM model asset', () => {
    expect(
      checkPayloadGuard({
        url: '/assets/numeric-a1b2c3.wasm',
        method: 'GET'
      })
    ).toBeNull();
    expect(
      checkPayloadGuard({
        url: '/src/runtime/wasm/numeric.wasm?url',
        method: 'GET'
      })
    ).toBeNull();
    expect(() =>
      checkPayloadGuard({
        url: 'https://elsewhere.invalid/assets/numeric-a1b2c3.wasm',
        method: 'GET'
      })
    ).toThrow(/Payload guard blocked/);
  });

  it('fails closed without consent or verified policy', () => {
    expect(() =>
      checkPayloadGuard(allowedInput({ riskBucket: 'medium' }, { consent: false }))
    ).toThrow(/missing category consent/);
    expect(() =>
      checkPayloadGuard(allowedInput({ riskBucket: 'medium' }, { policyProof: 'forged' }))
    ).toThrow(/unverified policy/);
  });

  it('includes test canaries and completes below 10 ms', () => {
    expect(TEST_CANARY_VALUES).toHaveLength(3);
    const start = performance.now();
    for (let i = 0; i < 100; i += 1) {
      checkPayloadGuard(
        allowedInput({ ageBand: '35-44', bmiBand: '25-30', riskBucket: 'medium' })
      );
    }
    const averageMs = (performance.now() - start) / 100;
    console.log(`[Payload guard latency] avg100=${averageMs.toFixed(3)}ms`);
    expect(averageMs).toBeLessThan(10);
  });

  it('records audit events without payload values', () => {
    const before = getGuardAuditEvents().length;
    expect(() => checkPayloadGuard(allowedInput({ secret: 'x' }))).toThrow();
    const event = getGuardAuditEvents().at(-1);
    expect(getGuardAuditEvents()).toHaveLength(before + 1);
    expect(event?.reason).not.toContain('secret');
  });

  it('blocks LOCAL_ONLY endpoints, invalid bodies, and non-JSON/array payloads', () => {
    expect(() =>
      checkPayloadGuard({
        url: '/api/v1/unknown',
        method: 'POST',
        body: '{}',
        featureId: 'bmi-budget-calculator',
        consent: true,
        policyProof
      })
    ).toThrow(/not in manifest allow-list/);

    expect(() => checkPayloadGuard(allowedInput(null, { body: null }))).toThrow(
      /missing serialized remote payload/
    );

    expect(() =>
      checkPayloadGuard(allowedInput(null, { body: JSON.stringify(['a']) }))
    ).toThrow(/must be a JSON object/);

    expect(() =>
      checkPayloadGuard(allowedInput(null, { body: 'dob=1991-04-12' }))
    ).toThrow(/undeclared serialized key/);

    expect(() =>
      checkPayloadGuard(
        allowedInput(
          { ageBand: '30-39', bmiBand: '25-29.9', riskBucket: 'MEDIUM' },
          {
            url: 'https://evil.example/api/v1/plans/recommend'
          }
        )
      )
    ).toThrow(/disallowed origin/);
  });

  it('intercepts globalThis.fetch via installGlobalFetchGuard and blocks unsafe requests', async () => {
    const originalFetch = Reflect.get(globalThis, 'fetch') as typeof fetch;
    const underlyingFetch = vi.fn(
      async () => new Response('{"ok":true}', { status: 200 })
    );
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('fetch', underlyingFetch);
    vi.resetModules();

    const guardMod = await import('./index');
    const { createTestPolicyProof: makeProof } = await import('./testPolicy');
    const proof = await makeProof();

    guardMod.installGlobalFetchGuard();
    const guardedGlobalFetch = Reflect.get(globalThis, 'fetch') as typeof fetch;

    // Disallowed non-API request is blocked before calling nativeFetch
    await expect(guardedGlobalFetch('https://tracker.invalid/collect')).rejects.toThrow(
      /Payload guard blocked/
    );
    expect(underlyingFetch).not.toHaveBeenCalled();

    // Unsupported FormData body is blocked
    const formData = new FormData();
    formData.append('a', '1');
    await expect(
      guardedGlobalFetch('/api/v1/plans/recommend', {
        method: 'POST',
        body: formData
      })
    ).rejects.toThrow(/unsupported serialized body type/);

    // Allowed URLSearchParams body via guardedFetch passes when fields are safe & declared
    await expect(
      guardMod.guardedFetch('/api/v1/plans/recommend', {
        method: 'POST',
        body: new URLSearchParams({ ageBand: '30-39' }),
        featureId: 'health-risk-check',
        consent: true,
        policyProof: proof
      })
    ).resolves.toBeDefined();
    expect(underlyingFetch).toHaveBeenCalledTimes(1);

    // Unsupported Uint8Array body via guardedFetch blocks cleanly
    await expect(
      guardMod.guardedFetch('/api/v1/plans/recommend', {
        method: 'POST',
        body: new Uint8Array([1, 2, 3]),
        featureId: 'health-risk-check',
        consent: true,
        policyProof: proof
      })
    ).rejects.toThrow(/unsupported serialized body type/);

    // Request object & URL object work when safe
    const req = new Request(`${window.location.origin}/api/v1/sessions`, {
      method: 'POST'
    });
    await expect(guardedGlobalFetch(req)).resolves.toBeDefined();
    await expect(
      guardedGlobalFetch(new URL(`${window.location.origin}/api/v1/sessions`), {
        method: 'POST'
      })
    ).resolves.toBeDefined();

    // Request with stream body triggers unsupported body block
    const reqWithBody = new Request(`${window.location.origin}/api/v1/plans/recommend`, {
      method: 'POST',
      body: JSON.stringify({ ageBand: '30-39' })
    });
    await expect(guardedGlobalFetch(reqWithBody)).rejects.toThrow(
      /unsupported serialized body/
    );

    // Endpoint resolution without explicit featureId falls back to manifest endpoint
    expect(
      guardMod.checkPayloadGuard({
        url: '/api/v1/plans/recommend',
        method: 'POST',
        body: JSON.stringify({ ageBand: '30-39' }),
        consent: true,
        policyProof: proof
      })?.id
    ).toBe('health-risk-check');

    // Audit failure during block propagates guardErrorWithAuditFailure
    vi.stubGlobal('indexedDB', undefined);
    await expect(
      guardMod.guardedFetch('/api/v1/plans/recommend', {
        method: 'POST',
        body: JSON.stringify({ ageBand: TEST_CANARY_VALUES[0] }),
        featureId: 'health-risk-check',
        consent: true,
        policyProof: proof
      })
    ).rejects.toThrow(/encrypted audit record could not be saved/);

    await expect(
      guardedGlobalFetch('/api/v1/plans/recommend', {
        method: 'POST',
        body: JSON.stringify({ ageBand: TEST_CANARY_VALUES[0] })
      })
    ).rejects.toThrow(/encrypted audit record could not be saved/);

    await expect(
      guardMod.guardedFetch('/api/v1/plans/recommend', {
        method: 'POST',
        body: new Uint8Array([1])
      })
    ).rejects.toThrow(/encrypted audit record could not be saved/);

    // Verify guardedFetch signature still exported on static module
    expect(typeof guardedFetch).toBe('function');
    expect(typeof installGlobalFetchGuard).toBe('function');
    Reflect.set(globalThis, 'fetch', originalFetch);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
