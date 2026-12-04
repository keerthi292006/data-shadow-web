import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../reconstruct', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../reconstruct')>();
  return {
    ...actual,
    appendAuditRecord: vi.fn(async () => {})
  };
});

describe('guarded request audit', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let appendAuditRecord: typeof import('../reconstruct').appendAuditRecord;
  let guardedFetch: typeof import('./index').guardedFetch;
  let getGuardAuditEvents: typeof import('./index').getGuardAuditEvents;
  let policyProof: string;

  beforeEach(async () => {
    vi.resetModules();
    fetchMock = vi.fn(async () => ({ ok: true }) as Response);
    vi.stubGlobal('fetch', fetchMock);
    ({ appendAuditRecord } = await import('../reconstruct'));
    ({ getGuardAuditEvents, guardedFetch } = await import('./index'));
    const { createTestPolicyProof } = await import('./testPolicy');
    policyProof = await createTestPolicyProof();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('records safe fields and exact UTF-8 bytes before sending an allowed request', async () => {
    const body = JSON.stringify({
      ageBand: '35-44',
      bmiBand: '25-30',
      riskBucket: 'medium'
    });

    await guardedFetch('/api/v1/plans/recommend', {
      method: 'POST',
      body,
      featureId: 'health-risk-check',
      consent: true,
      policyProof,
      audit: {
        route: 'SPLIT',
        reason: 'Using derived health bands.',
        fieldsCollected: ['dob', 'weightKg', 'heightCm'],
        transforms: ['derive', 'suppress'],
        bytesTraditional: 124
      }
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ body });
    expect(vi.mocked(appendAuditRecord)).toHaveBeenCalledWith(
      expect.objectContaining({
        feature: 'health-risk-check',
        route: 'SPLIT',
        fieldsCollected: ['dob', 'weightKg', 'heightCm'],
        fieldsSent: ['ageBand', 'bmiBand', 'riskBucket'],
        transforms: ['derive', 'suppress'],
        bytesTraditional: 124,
        bytesSent: new TextEncoder().encode(body).byteLength
      })
    );
  });

  it('records a blocked attempt without sent fields or payload bytes', async () => {
    const canary = 'DATASHADOW_TEST_PAN_ABCDE1234F';

    await expect(
      guardedFetch('/api/v1/plans/recommend', {
        method: 'POST',
        body: JSON.stringify({ ageBand: canary }),
        featureId: 'health-risk-check',
        consent: true,
        policyProof
      })
    ).rejects.toThrow(/Payload guard blocked/);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(vi.mocked(appendAuditRecord)).toHaveBeenCalledWith(
      expect.objectContaining({
        route: 'BLOCKED',
        fieldsSent: [],
        bytesSent: 0
      })
    );
    expect(JSON.stringify(vi.mocked(appendAuditRecord).mock.calls)).not.toContain(canary);
  });

  it('audits blocked attempts outside the API allow-list without storing their URL', async () => {
    await expect(
      guardedFetch('https://outside.invalid/collect?name=synthetic', {
        method: 'POST',
        body: JSON.stringify({ value: 'synthetic' })
      })
    ).rejects.toThrow(/Payload guard blocked/);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(vi.mocked(appendAuditRecord)).toHaveBeenCalledWith(
      expect.objectContaining({
        feature: 'unknown',
        route: 'BLOCKED',
        fieldsSent: [],
        bytesSent: 0
      })
    );
    expect(JSON.stringify(vi.mocked(appendAuditRecord).mock.calls)).not.toContain(
      'outside.invalid'
    );
    expect(getGuardAuditEvents().at(-1)?.endpoint).toBe('blocked-request');
  });
});
