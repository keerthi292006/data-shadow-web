import Dexie, { type Table } from 'dexie';
import type { FeatureManifest } from '../registry';

export const AUDIT_RECORDS_CHANGED_EVENT = 'datashadow-audit-records-changed';

export type AuditRoute = 'BLOCKED' | 'LOCAL' | 'QUEUE' | 'REMOTE' | 'SESSION' | 'SPLIT';

export interface AuditRecord {
  readonly feature: string;
  readonly route: AuditRoute;
  readonly reason: string;
  readonly fieldsCollected: readonly string[];
  readonly fieldsSent: readonly string[];
  readonly transforms: readonly string[];
  readonly bytesTraditional: number;
  readonly bytesSent: number;
  readonly timestamp: number;
}

export interface AuditRequestContext {
  readonly route?: AuditRoute;
  readonly reason?: string;
  readonly fieldsCollected?: readonly string[];
  readonly transforms?: readonly string[];
  readonly bytesTraditional?: number;
}

export interface PayloadComparison {
  readonly traditionalJson: string;
  readonly dataShadowJson: string | null;
  readonly bytesTraditional: number;
  readonly bytesSent: number;
  readonly bytesSaved: number;
  readonly percentReduction: number;
}

interface StoredAuditKey {
  readonly id: 'audit-key';
  readonly key: CryptoKey;
}

interface StoredAuditRecord {
  readonly id: string;
  readonly timestamp: number;
  readonly algorithm: 'AES-GCM';
  readonly iv: ArrayBuffer;
  readonly ciphertext: ArrayBuffer;
}

class AuditDatabase extends Dexie {
  readonly keys!: Table<StoredAuditKey, string>;
  readonly records!: Table<StoredAuditRecord, string>;

  constructor() {
    super('datashadow-audit-v1');
    this.version(1).stores({
      keys: 'id',
      records: 'id, timestamp'
    });
  }
}

const database = new AuditDatabase();
let auditKeyPromise: Promise<CryptoKey> | undefined;
const identifierPattern = /^[A-Za-z][A-Za-z0-9._:-]{0,63}$/;
const sensitiveTextPattern =
  /DATASHADOW_TEST_|[A-Z]{5}\d{4}[A-Z]|\b\d{12,16}\b|\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/i;
const validRoutes: readonly AuditRoute[] = [
  'BLOCKED',
  'LOCAL',
  'QUEUE',
  'REMOTE',
  'SESSION',
  'SPLIT'
];

function isValidIdentifier(value: string): boolean {
  return identifierPattern.test(value) && !sensitiveTextPattern.test(value);
}

function safeIdentifiers(values: readonly string[]): readonly string[] {
  return [...new Set(values.filter(isValidIdentifier))];
}

function safeReason(reason: string): string {
  const normalized = reason.replace(/\s+/g, ' ').trim();
  if (
    normalized.length === 0 ||
    normalized.length > 240 ||
    sensitiveTextPattern.test(normalized)
  ) {
    return 'Sensitive details omitted from this audit record.';
  }
  return normalized;
}

function validateByteCount(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Audit ${field} must be a non-negative whole number.`);
  }
  return value;
}

function validateTimestamp(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error('Audit timestamp must be a non-negative whole number.');
  }
  return value;
}

export function createAuditRecord(
  input: AuditRecord,
  timestamp = input.timestamp
): AuditRecord {
  return {
    feature: isValidIdentifier(input.feature) ? input.feature : 'unknown',
    route: validRoutes.includes(input.route) ? input.route : 'BLOCKED',
    reason: safeReason(input.reason),
    fieldsCollected: safeIdentifiers(input.fieldsCollected),
    fieldsSent: safeIdentifiers(input.fieldsSent),
    transforms: safeIdentifiers(input.transforms),
    bytesTraditional: validateByteCount(input.bytesTraditional, 'traditional byte count'),
    bytesSent: validateByteCount(input.bytesSent, 'sent byte count'),
    timestamp: validateTimestamp(timestamp)
  };
}

function isCollectedValue(value: unknown): boolean {
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return value !== undefined && value !== null;
}

export function buildTraditionalPayload(
  feature: Pick<FeatureManifest, 'inputs'>,
  collectedValues: Readonly<Record<string, unknown>>
): Readonly<Record<string, unknown>> {
  return Object.fromEntries(
    Object.keys(feature.inputs)
      .filter(
        (field) =>
          Object.prototype.hasOwnProperty.call(collectedValues, field) &&
          isCollectedValue(collectedValues[field])
      )
      .map((field) => [field, collectedValues[field]])
  );
}

export function createPayloadComparison(
  traditionalPayload: Readonly<Record<string, unknown>>,
  dataShadowJson: string | null
): PayloadComparison {
  const traditionalJson = JSON.stringify(traditionalPayload);
  if (traditionalJson === undefined) {
    throw new Error('Traditional comparison payload could not be serialized.');
  }
  const bytesTraditional = new TextEncoder().encode(traditionalJson).byteLength;
  const bytesSent = dataShadowJson
    ? new TextEncoder().encode(dataShadowJson).byteLength
    : 0;
  const bytesSaved = bytesTraditional - bytesSent;

  return {
    traditionalJson,
    dataShadowJson,
    bytesTraditional,
    bytesSent,
    bytesSaved,
    percentReduction:
      bytesTraditional === 0
        ? 0
        : Number(((bytesSaved / bytesTraditional) * 100).toFixed(1))
  };
}

export function reconstructResult(
  localContext: Readonly<Record<string, unknown>> | null,
  serverResponse: Readonly<Record<string, unknown>> | null
): Readonly<Record<string, unknown>> {
  return { ...(localContext ?? {}), ...(serverResponse ?? {}) };
}

async function getAuditKey(): Promise<CryptoKey> {
  if (!globalThis.crypto?.subtle || !globalThis.indexedDB) {
    throw new Error('Encrypted audit storage is unavailable in this browser.');
  }
  auditKeyPromise ??= (async () => {
    const stored = await database.keys.get('audit-key');
    if (stored) {
      if (
        stored.key.extractable ||
        stored.key.algorithm.name !== 'AES-GCM' ||
        !stored.key.usages.includes('encrypt') ||
        !stored.key.usages.includes('decrypt')
      ) {
        throw new Error('Stored audit key is invalid; refusing plaintext storage.');
      }
      return stored.key;
    }

    const key = await globalThis.crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
    await database.keys.put({ id: 'audit-key', key });
    return key;
  })().catch((error: unknown) => {
    auditKeyPromise = undefined;
    throw error;
  });
  return auditKeyPromise;
}

function notifyAuditRecordsChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(AUDIT_RECORDS_CHANGED_EVENT));
  }
}

function readStoredAuditRecord(value: unknown): AuditRecord {
  if (typeof value !== 'object' || value === null) {
    throw new Error('Stored audit record is invalid.');
  }

  const feature = Reflect.get(value, 'feature');
  const route = Reflect.get(value, 'route');
  const reason = Reflect.get(value, 'reason');
  const fieldsCollected = Reflect.get(value, 'fieldsCollected');
  const fieldsSent = Reflect.get(value, 'fieldsSent');
  const transforms = Reflect.get(value, 'transforms');
  const bytesTraditional = Reflect.get(value, 'bytesTraditional');
  const bytesSent = Reflect.get(value, 'bytesSent');
  const timestamp = Reflect.get(value, 'timestamp');
  const validRoute = validRoutes.find((candidate) => candidate === route);
  const isStringArray = (candidate: unknown): candidate is string[] =>
    Array.isArray(candidate) && candidate.every((entry) => typeof entry === 'string');

  if (
    typeof feature !== 'string' ||
    !validRoute ||
    typeof reason !== 'string' ||
    !isStringArray(fieldsCollected) ||
    !isStringArray(fieldsSent) ||
    !isStringArray(transforms) ||
    typeof bytesTraditional !== 'number' ||
    typeof bytesSent !== 'number' ||
    typeof timestamp !== 'number'
  ) {
    throw new Error('Stored audit record is invalid.');
  }

  return createAuditRecord({
    feature,
    route: validRoute,
    reason,
    fieldsCollected,
    fieldsSent,
    transforms,
    bytesTraditional,
    bytesSent,
    timestamp
  });
}

export async function appendAuditRecord(input: AuditRecord): Promise<void> {
  const record = createAuditRecord(input);
  const key = await getAuditKey();
  const id = globalThis.crypto.randomUUID();
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const additionalData = new TextEncoder().encode(`${id}:${record.timestamp}`);
  const ciphertext = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData },
    key,
    new TextEncoder().encode(JSON.stringify(record))
  );
  await database.records.put({
    id,
    timestamp: record.timestamp,
    algorithm: 'AES-GCM',
    iv: iv.buffer,
    ciphertext
  });
  notifyAuditRecordsChanged();
}

export async function getAuditRecords(): Promise<readonly AuditRecord[]> {
  const records = await database.records.orderBy('timestamp').reverse().toArray();
  if (records.length === 0) return [];
  const key = await getAuditKey();
  return Promise.all(
    records.map(async (stored) => {
      const additionalData = new TextEncoder().encode(`${stored.id}:${stored.timestamp}`);
      const plaintext = await globalThis.crypto.subtle.decrypt(
        {
          name: stored.algorithm,
          iv: new Uint8Array(stored.iv),
          additionalData
        },
        key,
        stored.ciphertext
      );
      const parsed: unknown = JSON.parse(new TextDecoder().decode(plaintext));
      const record = readStoredAuditRecord(parsed);
      if (record.timestamp !== stored.timestamp) {
        throw new Error('Stored audit record metadata is invalid.');
      }
      return record;
    })
  );
}

export async function clearAuditRecords(): Promise<void> {
  await database.records.clear();
  notifyAuditRecordsChanged();
}

export function filterAuditRecords(
  records: readonly AuditRecord[],
  filter: string
): readonly AuditRecord[] {
  const query = filter.trim().toLocaleLowerCase();
  if (!query) return records;
  return records.filter((record) =>
    [
      record.feature,
      record.route,
      record.reason,
      ...record.fieldsCollected,
      ...record.fieldsSent,
      ...record.transforms,
      String(record.bytesTraditional),
      String(record.bytesSent),
      new Date(record.timestamp).toISOString()
    ]
      .join(' ')
      .toLocaleLowerCase()
      .includes(query)
  );
}

export function serializeAuditJson(records: readonly AuditRecord[]): string {
  return JSON.stringify(
    records.map((record) => createAuditRecord(record)),
    null,
    2
  );
}

function csvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

export function serializeAuditCsv(records: readonly AuditRecord[]): string {
  const columns: readonly (keyof AuditRecord)[] = [
    'feature',
    'route',
    'reason',
    'fieldsCollected',
    'fieldsSent',
    'transforms',
    'bytesTraditional',
    'bytesSent',
    'timestamp'
  ];
  const header = columns.map(csvCell).join(',');
  const rows = records.map((entry) => {
    const record = createAuditRecord(entry);
    return columns
      .map((column) => {
        const value = record[column];
        return csvCell(Array.isArray(value) ? value.join('|') : String(value));
      })
      .join(',');
  });
  return [header, ...rows].join('\r\n');
}
