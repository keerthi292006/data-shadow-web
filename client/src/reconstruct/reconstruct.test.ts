import 'fake-indexeddb/auto';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultRegistry } from '../registry';
import {
  appendAuditRecord,
  AUDIT_RECORDS_CHANGED_EVENT,
  buildTraditionalPayload,
  clearAuditRecords,
  createAuditRecord,
  createPayloadComparison,
  filterAuditRecords,
  getAuditRecords,
  reconstructResult,
  serializeAuditCsv,
  serializeAuditJson,
  type AuditRecord
} from './index';

beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto);
  await clearAuditRecords();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('client reconstruction and audit metadata', () => {
  it('builds a display-only traditional payload from non-empty declared local inputs only', () => {
    const feature = defaultRegistry.get('loan-pre-eligibility');
    if (!feature) throw new Error('Loan feature manifest is unavailable.');

    expect(
      buildTraditionalPayload(feature, {
        name: 'Ravi Kumar',
        pan: 'ABCDE1234F',
        monthlyIncome: 75000,
        phone: '',
        email: '   ',
        undeclared: 'must not be included'
      })
    ).toEqual({
      name: 'Ravi Kumar',
      pan: 'ABCDE1234F',
      monthlyIncome: 75000
    });
  });

  it('measures compact JSON byte sizes as UTF-8 and handles null/zero payloads', () => {
    const traditional = { region: 'Maharashtra', symbol: '₹' };
    const remoteJson = JSON.stringify({ incomeBand: '60k-90k' });
    const comparison = createPayloadComparison(traditional, remoteJson);

    expect(comparison.traditionalJson).toBe(JSON.stringify(traditional));
    expect(comparison.bytesTraditional).toBe(
      new TextEncoder().encode(JSON.stringify(traditional)).byteLength
    );
    expect(comparison.bytesSent).toBe(new TextEncoder().encode(remoteJson).byteLength);
    expect(comparison.bytesSaved).toBe(
      comparison.bytesTraditional - comparison.bytesSent
    );

    const localOnly = createPayloadComparison(traditional, null);
    expect(localOnly.bytesSent).toBe(0);
    expect(localOnly.percentReduction).toBe(100);

    const empty = createPayloadComparison({}, null);
    expect(empty.bytesTraditional).toBe(2);
    expect(empty.percentReduction).toBe(100);
  });

  it('merges local context with server response in reconstructResult', () => {
    expect(
      reconstructResult({ bmi: 27.6, riskBucket: 'MEDIUM' }, { planId: 'PLN-204' })
    ).toEqual({
      bmi: 27.6,
      riskBucket: 'MEDIUM',
      planId: 'PLN-204'
    });
    expect(reconstructResult(null, null)).toEqual({});
  });

  it('removes canaries from audit fields and both export formats and validates bounds', () => {
    const canary = 'DATASHADOW_TEST_PAN_ABCDE1234F';
    const record = createAuditRecord({
      feature: canary,
      route: 'INVALID' as unknown as AuditRecord['route'],
      reason: `blocked ${canary}`,
      fieldsCollected: ['name', canary],
      fieldsSent: [canary, 'incomeBand'],
      transforms: ['derive'],
      bytesTraditional: 86,
      bytesSent: 31,
      timestamp: 1_700_000_000_000
    });
    const json = serializeAuditJson([record]);
    const csv = serializeAuditCsv([record]);

    expect(record.feature).toBe('unknown');
    expect(record.route).toBe('BLOCKED');
    expect(record.reason).toBe('Sensitive details omitted from this audit record.');
    expect(record.fieldsCollected).toEqual(['name']);
    expect(record.fieldsSent).toEqual(['incomeBand']);
    expect(json).not.toContain(canary);
    expect(csv).not.toContain(canary);

    expect(() => createAuditRecord({ ...record, bytesTraditional: -1 })).toThrow(
      /non-negative whole number/
    );
    expect(() => createAuditRecord({ ...record, timestamp: 1.5 })).toThrow(
      /non-negative whole number/
    );
  });

  it('encrypts, reads, and clears audit records in IndexedDB with AES-GCM', async () => {
    expect(await getAuditRecords()).toEqual([]);

    const onChange = vi.fn();
    window.addEventListener(AUDIT_RECORDS_CHANGED_EVENT, onChange);

    await appendAuditRecord({
      feature: 'health-risk-check',
      route: 'SPLIT',
      reason: 'Derived health bands sent.',
      fieldsCollected: ['dob', 'weightKg'],
      fieldsSent: ['ageBand'],
      transforms: ['derive', 'suppress'],
      bytesTraditional: 175,
      bytesSent: 61,
      timestamp: 1_700_000_000_100
    });
    await appendAuditRecord({
      feature: 'bmi-budget-calculator',
      route: 'LOCAL',
      reason: 'Local computation only.',
      fieldsCollected: ['weightKg', 'heightCm'],
      fieldsSent: [],
      transforms: ['derive'],
      bytesTraditional: 76,
      bytesSent: 0,
      timestamp: 1_700_000_000_200
    });

    const loaded = await getAuditRecords();
    expect(loaded).toHaveLength(2);
    expect(loaded[0]?.feature).toBe('bmi-budget-calculator');
    expect(loaded[1]?.feature).toBe('health-risk-check');
    expect(onChange).toHaveBeenCalledTimes(2);

    await clearAuditRecords();
    expect(await getAuditRecords()).toEqual([]);
    window.removeEventListener(AUDIT_RECORDS_CHANGED_EVENT, onChange);
  });

  it('filters records by safe metadata fields and returns all when query is blank', () => {
    const record: AuditRecord = {
      feature: 'health-risk-check',
      route: 'SPLIT',
      reason: 'Using derived health bands.',
      fieldsCollected: ['dob', 'weightKg'],
      fieldsSent: ['ageBand'],
      transforms: ['derive', 'suppress'],
      bytesTraditional: 144,
      bytesSent: 47,
      timestamp: 1_700_000_000_000
    };

    expect(filterAuditRecords([record], '')).toEqual([record]);
    expect(filterAuditRecords([record], 'ageBand')).toEqual([record]);
    expect(filterAuditRecords([record], '144')).toEqual([record]);
    expect(filterAuditRecords([record], 'Ravi')).toEqual([]);
  });
});
