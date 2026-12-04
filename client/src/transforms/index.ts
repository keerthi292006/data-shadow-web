import type { FeatureManifest, TransformName } from '../registry';
import type { ReplanAfterFailure } from '../runtime';
import { executeLocalFunction } from '../runtime';
import { isLocalFunctionId } from '../runtime/functions';

export type TransformType = TransformName;

export type TransformOutcome = 'applied' | 'coarsened' | 'suppressed';

export interface TransformLogEntry {
  readonly transform: TransformType;
  readonly outcome: TransformOutcome;
  readonly fields: readonly string[];
}

export interface TransformResult {
  readonly payload: Readonly<Record<string, unknown>>;
  readonly localData: Readonly<Record<string, unknown>> | null;
  readonly encryptedLocalData: Readonly<Record<string, CiphertextEnvelope>>;
  readonly log: readonly TransformLogEntry[];
}

export interface CiphertextEnvelope {
  readonly algorithm: 'AES-GCM';
  readonly iv: Uint8Array;
  readonly ciphertext: ArrayBuffer;
}

export interface BucketEntry {
  readonly count: number;
  readonly parent?: string;
}

export type BucketHierarchy = Readonly<
  Record<string, Readonly<Record<string, BucketEntry>>>
>;

export interface TokenizationMapping {
  readonly sourceField: string;
  readonly outputField: string;
}

export type TokenizeValue = (value: string) => Promise<string>;

const L1_VECTOR_SENSITIVITY = 2;

export interface PrivacyBudget {
  readonly maximumEpsilon: number;
  readonly spentEpsilon: number;
  spend(epsilon: number): boolean;
}

export interface PrivacyBudgetStore {
  get(): string | null;
  set(value: string): void;
}

export interface TransformOptions {
  readonly bucketHierarchy?: BucketHierarchy;
  readonly minimumK?: number;
  readonly tokenizationMappings?: readonly TokenizationMapping[];
  readonly tokenizeValue?: TokenizeValue;
  readonly dpFields?: readonly string[];
  readonly epsilon?: number;
  readonly privacyBudget?: PrivacyBudget;
  readonly randomSource?: () => number;
  readonly encryptionKey?: CryptoKey;
  readonly encryptFields?: readonly string[];
  readonly replan?: ReplanAfterFailure;
}

export type TransformFeature = Pick<
  FeatureManifest,
  'localFunction' | 'inputs' | 'remoteNeeds'
> & {
  readonly transforms: readonly TransformType[];
};

export class IncompleteRemotePayloadError extends Error {
  constructor(readonly missingFields: readonly string[]) {
    super(
      `Required remote fields are missing after minimization: ${missingFields.join(', ')}.`
    );
    this.name = 'IncompleteRemotePayloadError';
  }
}

export function createPrivacyBudget(
  maximumEpsilon = 5,
  store?: PrivacyBudgetStore
): PrivacyBudget {
  if (!Number.isFinite(maximumEpsilon) || maximumEpsilon <= 0) {
    throw new Error('Privacy budget must be a positive finite number.');
  }
  let spentEpsilon = 0;
  const readSpent = (): number => {
    if (!store) return spentEpsilon;
    const stored = store.get();
    if (stored === null) return 0;
    const parsed = Number(stored);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > maximumEpsilon) {
      throw new Error('Stored DP privacy budget is invalid; refusing further release.');
    }
    return parsed;
  };
  return {
    maximumEpsilon,
    get spentEpsilon() {
      return readSpent();
    },
    spend(epsilon: number): boolean {
      if (!Number.isFinite(epsilon) || epsilon <= 0) {
        throw new Error('DP epsilon must be a positive finite number.');
      }
      const currentSpent = readSpent();
      if (currentSpent + epsilon > maximumEpsilon) return false;
      const nextSpent = currentSpent + epsilon;
      store?.set(String(nextSpent));
      spentEpsilon = nextSpent;
      return true;
    }
  };
}

function unavailablePrivacyBudget(): PrivacyBudget {
  return {
    maximumEpsilon: 5,
    spentEpsilon: 5,
    spend: () => false
  };
}

function createSessionPrivacyBudget(): PrivacyBudget {
  try {
    const storage = globalThis.sessionStorage;
    if (!storage) return unavailablePrivacyBudget();
    const key = 'datashadow.dp-epsilon.v1';
    return createPrivacyBudget(5, {
      get: () => storage.getItem(key),
      set: (value) => storage.setItem(key, value)
    });
  } catch {
    return unavailablePrivacyBudget();
  }
}

let sessionPrivacyBudget: PrivacyBudget | undefined;

function getSessionPrivacyBudget(): PrivacyBudget {
  sessionPrivacyBudget ??= createSessionPrivacyBudget();
  return sessionPrivacyBudget;
}

function log(
  entries: TransformLogEntry[],
  transform: TransformType,
  outcome: TransformOutcome,
  fields: readonly string[]
): void {
  entries.push({ transform, outcome, fields: [...fields] });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function generalize(
  data: Record<string, unknown>,
  hierarchy: BucketHierarchy | undefined,
  minimumK: number
): { data: Record<string, unknown>; changed: string[]; suppressed: string[] } {
  const result = { ...data };
  const changed: string[] = [];
  const suppressed: string[] = [];

  for (const [field, value] of Object.entries(result)) {
    const fieldHierarchy = hierarchy?.[field];
    if (!fieldHierarchy || (typeof value !== 'string' && typeof value !== 'number')) {
      delete result[field];
      suppressed.push(field);
      continue;
    }

    let bucket = String(value);
    let entry = fieldHierarchy[bucket];
    const visited = new Set<string>();
    let coarsened = false;
    while (entry && entry.count < minimumK) {
      if (!entry.parent || visited.has(bucket)) {
        entry = undefined;
        break;
      }
      visited.add(bucket);
      bucket = entry.parent;
      entry = fieldHierarchy[bucket];
      coarsened = true;
    }

    if (!entry) {
      delete result[field];
      suppressed.push(field);
    } else {
      if (coarsened) {
        result[field] = bucket;
        changed.push(field);
      }
    }
  }

  return { data: result, changed, suppressed };
}

function secureUniform(): number {
  const values = new Uint32Array(1);
  globalThis.crypto.getRandomValues(values);
  return (values[0]! + 0.5) / 0x1_0000_0000;
}

export function sampleLaplace(
  epsilon = 1,
  sensitivity = 1,
  randomSource: () => number = secureUniform
): number {
  if (!Number.isFinite(epsilon) || epsilon <= 0) {
    throw new Error('DP epsilon must be a positive finite number.');
  }
  if (!Number.isFinite(sensitivity) || sensitivity <= 0) {
    throw new Error('DP sensitivity must be a positive finite number.');
  }
  const sampled = randomSource();
  if (!Number.isFinite(sampled) || sampled < 0 || sampled > 1) {
    throw new Error('DP random source must return a value between zero and one.');
  }
  const uniform = Math.min(1 - Number.EPSILON, Math.max(Number.EPSILON, sampled)) - 0.5;
  return -(
    (sensitivity / epsilon) *
    Math.sign(uniform) *
    Math.log(1 - 2 * Math.abs(uniform))
  );
}

function normalizedVector(value: unknown): {
  values: number[];
  restore: (values: number[]) => unknown;
} {
  if (Array.isArray(value) && value.every((item) => typeof item === 'number')) {
    return { values: value, restore: (values) => values };
  }
  if (isRecord(value)) {
    const entries = Object.entries(value);
    if (entries.every(([, item]) => typeof item === 'number')) {
      return {
        values: entries.map(([, item]) => item as number),
        restore: (values) =>
          Object.fromEntries(entries.map(([key], index) => [key, values[index]]))
      };
    }
  }
  throw new Error('DP transform accepts only numeric vectors.');
}

function applyDpNoise(
  value: unknown,
  epsilon: number,
  randomSource: () => number
): unknown {
  const vector = normalizedVector(value);
  if (vector.values.some((item) => !Number.isFinite(item) || item < 0 || item > 1)) {
    throw new Error('DP vector entries must be finite values in the range [0, 1].');
  }
  const total = vector.values.reduce((sum, item) => sum + item, 0);
  const normalized =
    total > 1 ? vector.values.map((item) => item / total) : vector.values;
  const noised = normalized.map((item) =>
    Math.min(
      1,
      Math.max(0, item + sampleLaplace(epsilon, L1_VECTOR_SENSITIVITY, randomSource))
    )
  );
  return vector.restore(noised);
}

async function encryptValue(value: unknown, key: CryptoKey): Promise<CiphertextEnvelope> {
  if (
    key.extractable ||
    key.algorithm.name !== 'AES-GCM' ||
    !key.usages.includes('encrypt')
  ) {
    throw new Error(
      'Encryption requires a non-extractable AES-GCM key with encrypt usage.'
    );
  }
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(value));
  const ciphertext = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plaintext
  );
  return { algorithm: 'AES-GCM', iv, ciphertext };
}

export async function createVaultKey(): Promise<CryptoKey> {
  return globalThis.crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt'
  ]);
}

export async function applyTransforms(
  feature: TransformFeature,
  source: Readonly<Record<string, unknown>>,
  options: TransformOptions = {}
): Promise<TransformResult> {
  const data = { ...source };
  const encryptedLocalData: Record<string, CiphertextEnvelope> = {};
  const transformLog: TransformLogEntry[] = [];
  let working = data;
  let localData: Record<string, unknown> | null = null;
  const minimumK = options.minimumK ?? 10;
  if (!Number.isInteger(minimumK) || minimumK < 1) {
    throw new Error('Minimum bucket size must be a positive whole number.');
  }
  const order: readonly TransformType[] = [
    'derive',
    'generalize',
    'tokenize',
    'dp',
    'encrypt',
    'suppress'
  ];
  let lastOrder = -1;
  for (const transform of feature.transforms) {
    const index = order.indexOf(transform);
    if (index < lastOrder) {
      throw new Error('Transforms must follow the TRD pipeline order.');
    }
    lastOrder = index;
  }

  for (const transform of feature.transforms) {
    if (transform === 'suppress') continue;
    switch (transform) {
      case 'derive': {
        if (!feature.localFunction || !isLocalFunctionId(feature.localFunction)) {
          throw new Error('The feature does not declare a supported local function.');
        }
        working = await executeLocalFunction(feature.localFunction, working, {
          replan: options.replan
        });
        localData = working;
        log(transformLog, 'derive', 'applied', Object.keys(working));
        break;
      }
      case 'generalize': {
        const result = generalize(working, options.bucketHierarchy, minimumK);
        working = result.data;
        log(transformLog, 'generalize', 'coarsened', result.changed);
        log(transformLog, 'generalize', 'suppressed', result.suppressed);
        break;
      }
      case 'tokenize': {
        if (!options.tokenizeValue || !options.tokenizationMappings?.length) {
          throw new Error(
            'Tokenization requires an OPRF-backed token provider and field map.'
          );
        }
        const mappings = [];
        if (options.tokenizationMappings.length !== 1) {
          throw new Error(
            'Each remote token field must be produced from one identifier.'
          );
        }
        for (const mapping of options.tokenizationMappings) {
          if (!feature.remoteNeeds.includes(mapping.outputField)) {
            throw new Error('Tokenization output must be declared in remoteNeeds.');
          }
          const value = working[mapping.sourceField];
          if (typeof value !== 'string') {
            throw new Error(
              `Tokenization source "${mapping.sourceField}" must be a string.`
            );
          }
          const token = await options.tokenizeValue(value);
          if (token.length === 0 || token === value) {
            throw new Error(
              'Tokenization provider returned an empty or unblinded token.'
            );
          }
          working[mapping.outputField] = token;
          delete working[mapping.sourceField];
          mappings.push(mapping.sourceField);
        }
        log(transformLog, 'tokenize', 'applied', mappings);
        break;
      }
      case 'dp': {
        if (!options.dpFields?.length) {
          throw new Error('DP transform requires explicit vector fields.');
        }
        if (options.dpFields.some((field) => !feature.remoteNeeds.includes(field))) {
          throw new Error('DP fields must be declared in remoteNeeds.');
        }
        const epsilon = options.epsilon ?? 1;
        const budget = options.privacyBudget ?? getSessionPrivacyBudget();
        for (const field of options.dpFields) {
          if (working[field] === undefined) {
            throw new Error(`DP vector "${field}" is missing.`);
          }
          normalizedVector(working[field]);
        }
        if (!budget.spend(epsilon * options.dpFields.length)) {
          throw new Error(
            'DP privacy budget is exhausted; use cached noise or local-only processing.'
          );
        }
        const randomSource = options.randomSource ?? secureUniform;
        for (const field of options.dpFields) {
          working[field] = applyDpNoise(working[field], epsilon, randomSource);
        }
        log(transformLog, 'dp', 'applied', options.dpFields);
        break;
      }
      case 'encrypt': {
        if (!options.encryptionKey || !options.encryptFields?.length) {
          throw new Error('Encryption requires a vault key and explicit local fields.');
        }
        for (const field of options.encryptFields) {
          if (working[field] === undefined) {
            throw new Error(`Field "${field}" selected for encryption is missing.`);
          }
          encryptedLocalData[field] = await encryptValue(
            working[field],
            options.encryptionKey
          );
          delete working[field];
        }
        log(transformLog, 'encrypt', 'applied', options.encryptFields);
        break;
      }
    }
  }

  const forbiddenRawFields = new Set(
    Object.entries(feature.inputs)
      .filter(([, tag]) => tag.level === 'L2' || tag.level === 'L3')
      .map(([field]) => field)
  );
  const allowedFields = new Set(feature.remoteNeeds);
  const payload: Record<string, unknown> = {};
  const suppressedFields: string[] = [];
  for (const [field, value] of Object.entries(working)) {
    if (allowedFields.has(field) && !forbiddenRawFields.has(field)) {
      payload[field] = value;
    } else {
      suppressedFields.push(field);
    }
  }
  log(transformLog, 'suppress', 'suppressed', suppressedFields);

  const missingFields = feature.remoteNeeds.filter(
    (field) => payload[field] === undefined
  );
  if (missingFields.length > 0) {
    throw new IncompleteRemotePayloadError(missingFields);
  }

  return {
    payload,
    localData,
    encryptedLocalData,
    log: transformLog
  };
}
