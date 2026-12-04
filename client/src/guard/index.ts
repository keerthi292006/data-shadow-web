import { classifyField } from '../classifier';
import {
  appendAuditRecord,
  createAuditRecord,
  type AuditRequestContext,
  type AuditRoute
} from '../reconstruct';
import { defaultRegistry, type FeatureManifest } from '../registry';
import { isVerifiedPolicyProof } from './policy';

export interface GuardedRequestInit extends Omit<RequestInit, 'body'> {
  readonly body?: BodyInit | null;
  readonly featureId?: string;
  readonly consent?: boolean;
  readonly policyProof?: string;
  readonly audit?: AuditRequestContext;
}

export interface PayloadGuardInput {
  readonly url: string;
  readonly method?: string;
  readonly body?: string | null;
  readonly featureId?: string;
  readonly consent?: boolean;
  readonly policyProof?: string;
  readonly headers?: Headers;
}

export interface GuardAuditEvent {
  readonly timestamp: number;
  readonly reason: string;
  readonly featureId: string | null;
  readonly endpoint: string;
}

export const TEST_CANARY_VALUES = [
  'DATASHADOW_TEST_PAN_ABCDE1234F',
  'DATASHADOW_TEST_AADHAAR_237193995051',
  'DATASHADOW_TEST_CARD_4111111111111111'
] as const;

const auditEvents: GuardAuditEvent[] = [];

function safeAuditEndpoint(endpoint: string): string {
  try {
    const origin =
      typeof location !== 'undefined'
        ? location.origin
        : typeof self !== 'undefined'
          ? self.location.origin
          : 'https:' + '//datashadow.invalid';
    const pathname = new URL(endpoint, origin).pathname;
    const isKnownEndpoint =
      pathname === '/api/v1/sessions' ||
      pathname === '/api/v1/policy' ||
      defaultRegistry.list().some((feature) => feature.remoteEndpoint === pathname);
    return isKnownEndpoint ? pathname : 'blocked-request';
  } catch {
    return 'blocked-request';
  }
}

function recordBlock(reason: string, featureId: string | null, endpoint: string): never {
  auditEvents.push({
    timestamp: Date.now(),
    reason,
    featureId: featureId && defaultRegistry.get(featureId) ? featureId : null,
    endpoint: safeAuditEndpoint(endpoint)
  });
  throw new Error(`Payload guard blocked: ${reason}`);
}

export function getGuardAuditEvents(): readonly GuardAuditEvent[] {
  return [...auditEvents];
}

function toApiPath(url: string): string {
  try {
    const parsed = url.startsWith('/')
      ? new URL(url, 'https:' + '//datashadow.invalid')
      : new URL(url);
    if (!/^\/api\/v1\//.test(parsed.pathname)) {
      throw new Error('not-an-api-path');
    }
    if (url.startsWith('http')) {
      const localOrigin =
        typeof location !== 'undefined'
          ? location.origin
          : typeof self !== 'undefined'
            ? self.location.origin
            : null;
      if (parsed.origin !== localOrigin) {
        throw new Error('external-origin');
      }
    }
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    throw new Error('invalid');
  }
}

function isAllowedModelAsset(input: PayloadGuardInput, method: string): boolean {
  if (
    method !== 'GET' ||
    input.featureId ||
    (input.body !== undefined && input.body !== null && input.body.length > 0)
  ) {
    return false;
  }
  try {
    const parsed = new URL(
      input.url,
      typeof location !== 'undefined'
        ? location.origin
        : 'https:' + '//datashadow.invalid'
    );
    const localOrigin =
      typeof location !== 'undefined'
        ? location.origin
        : typeof self !== 'undefined'
          ? self.location.origin
          : 'https:' + '//datashadow.invalid';
    const allowedPath =
      /^\/assets\/numeric-[A-Za-z0-9_-]+\.wasm$/.test(parsed.pathname) ||
      parsed.pathname === '/src/runtime/wasm/numeric.wasm';
    const allowedQuery =
      parsed.search === '' || parsed.search === '?import' || parsed.search === '?url';
    return parsed.origin === localOrigin && allowedPath && allowedQuery;
  } catch {
    return false;
  }
}

function decodeRepeated(value: string): string[] {
  const variants = new Set([value]);
  let current = value;
  for (let i = 0; i < 3; i += 1) {
    try {
      current = decodeURIComponent(current);
      variants.add(current);
    } catch {
      break;
    }
  }
  current = value;
  for (let i = 0; i < 2; i += 1) {
    try {
      if (!/^[A-Za-z0-9+/=_-]+$/.test(current) || current.length < 16) break;
      current =
        typeof atob === 'function'
          ? atob(current.replace(/-/g, '+').replace(/_/g, '/'))
          : '';
      if (!current) break;
      variants.add(current);
    } catch {
      break;
    }
  }
  return [...variants];
}

function getFeatureForEndpoint(path: string): FeatureManifest | undefined {
  const pathname = path.split('?')[0] ?? '';
  return defaultRegistry.list().find((feature) => feature.remoteEndpoint === pathname);
}

function isSensitiveText(value: string): boolean {
  if (
    /\b(?:19|20)\d{2}[-/](?:0[1-9]|1[0-2])[-/](?:0[1-9]|[12]\d|3[01])\b/.test(value) ||
    /\b(?:0[1-9]|[12]\d|3[01])[-/](?:0[1-9]|1[0-2])[-/](?:19|20)\d{2}\b/.test(value) ||
    /\b(?:[-+]?(?:1[0-8]\d|90)(?:\.\d+)?)\s*,\s*(?:[-+]?(?:1[0-7]\d|180)(?:\.\d+)?)\b/.test(
      value
    )
  ) {
    return true;
  }
  for (const variant of decodeRepeated(value)) {
    const classification = classifyField('outbound', variant);
    if (
      classification.detector !== 'default' &&
      (classification.level === 'L2' || classification.level === 'L3')
    ) {
      return true;
    }
  }
  return TEST_CANARY_VALUES.some((canary) => value.includes(canary));
}

function validateUrl(url: string, feature: FeatureManifest): void {
  const parsed = new URL(
    url.startsWith('/') ? url : url,
    'https:' + '//datashadow.invalid'
  );
  for (const [key, value] of parsed.searchParams.entries()) {
    if (!feature.remoteNeeds.includes(key)) {
      recordBlock('undeclared query key', feature.id, parsed.pathname);
    }
    if (isSensitiveText(value)) {
      recordBlock('raw or sensitive query value', feature.id, parsed.pathname);
    }
  }
}

function validateJsonValue(value: unknown, feature: FeatureManifest, depth = 0): void {
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    if (typeof value === 'string' && isSensitiveText(value)) {
      recordBlock(
        'raw or sensitive serialized value',
        feature.id,
        feature.remoteEndpoint ?? ''
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item !== null && typeof item === 'object') {
        if (depth > 0) {
          recordBlock(
            'nested object in remote payload',
            feature.id,
            feature.remoteEndpoint ?? ''
          );
        }
        validateJsonValue(item, feature, depth + 1);
      } else {
        validateJsonValue(item, feature, depth);
      }
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (depth === 0) {
        if (!feature.remoteNeeds.includes(key)) {
          recordBlock(
            'undeclared serialized key',
            feature.id,
            feature.remoteEndpoint ?? ''
          );
        }
      } else {
        recordBlock('nested serialized key', feature.id, feature.remoteEndpoint ?? '');
      }
      validateJsonValue(nested, feature, depth + 1);
    }
  }
}

export function checkPayloadGuard(input: PayloadGuardInput): FeatureManifest | null {
  const method = (input.method ?? 'GET').toUpperCase();
  if (isAllowedModelAsset(input, method)) return null;

  let path: string;
  try {
    path = toApiPath(input.url);
  } catch {
    return recordBlock(
      'disallowed origin or non-API path',
      input.featureId ?? null,
      input.url
    );
  }

  const pathname = path.split('?')[0] ?? '';
  if (
    pathname === '/api/v1/sessions' &&
    method === 'POST' &&
    !input.featureId &&
    !path.includes('?') &&
    (input.body === undefined || input.body === null || input.body.length === 0)
  ) {
    return null;
  }
  if (
    pathname === '/api/v1/policy' &&
    method === 'GET' &&
    !input.featureId &&
    !path.includes('?') &&
    (input.body === undefined || input.body === null || input.body.length === 0) &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      input.headers?.get('X-Session-ID') ?? ''
    )
  ) {
    return null;
  }

  const feature = input.featureId
    ? defaultRegistry.get(input.featureId)
    : getFeatureForEndpoint(path);
  if (!feature || feature.remoteEndpoint !== path.split('?')[0]) {
    return recordBlock(
      'URL or featureId not in manifest allow-list',
      input.featureId ?? null,
      path
    );
  }
  if (feature.consentCategory !== 'none' && input.consent !== true) {
    return recordBlock('missing category consent', feature.id, path);
  }
  if (!isVerifiedPolicyProof(input.policyProof)) {
    return recordBlock('unverified policy', feature.id, path);
  }
  if (feature.class === 'LOCAL_ONLY' || !feature.remoteEndpoint) {
    return recordBlock('feature has no permitted remote endpoint', feature.id, path);
  }

  validateUrl(input.url, feature);

  if (['POST', 'PUT', 'PATCH'].includes(method)) {
    if (input.body === null || input.body === undefined || input.body.length === 0) {
      return recordBlock('missing serialized remote payload', feature.id, path);
    }
    let serialized: unknown;
    try {
      serialized = JSON.parse(input.body);
    } catch {
      const params = new URLSearchParams(input.body);
      serialized = Object.fromEntries(params.entries());
    }
    if (!serialized || typeof serialized !== 'object' || Array.isArray(serialized)) {
      return recordBlock('remote payload must be a JSON object', feature.id, path);
    }
    validateJsonValue(serialized, feature);
  }
  return feature;
}

const nativeFetch = globalThis.fetch.bind(globalThis);

function getApiPath(url: string): string | null {
  try {
    const origin =
      typeof location !== 'undefined'
        ? location.origin
        : typeof self !== 'undefined'
          ? self.location.origin
          : 'https:' + '//datashadow.invalid';
    const path = new URL(url, origin).pathname;
    return /^\/api\/v1\//.test(path) ? path : null;
  } catch {
    return null;
  }
}

function getBodyFields(body: string | null): readonly string[] {
  if (!body) return [];
  try {
    const parsed: unknown = JSON.parse(body);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? Object.keys(parsed)
      : [];
  } catch {
    return [...new URLSearchParams(body).keys()];
  }
}

function getRequestFields(url: string, body: string | null): readonly string[] {
  const fields = new Set(getBodyFields(body));
  try {
    const origin =
      typeof location !== 'undefined'
        ? location.origin
        : 'https:' + '//datashadow.invalid';
    for (const key of new URL(url, origin).searchParams.keys()) fields.add(key);
  } catch {
    return [...fields];
  }
  return [...fields];
}

async function writeRequestAudit(
  url: string,
  body: string | null,
  featureId: string | undefined,
  context: AuditRequestContext | undefined,
  blocked: boolean
): Promise<void> {
  const path = getApiPath(url);
  if (!path && !blocked) return;

  const feature = featureId ? defaultRegistry.get(featureId) : undefined;
  const isSessionRequest = path === '/api/v1/sessions';
  const isPolicyRequest = path === '/api/v1/policy';
  const featureName =
    feature?.id ??
    (isSessionRequest ? 'anonymous-session' : isPolicyRequest ? 'policy' : 'unknown');
  const defaultRoute: AuditRoute = isSessionRequest
    ? 'SESSION'
    : isPolicyRequest
      ? 'REMOTE'
      : feature?.class === 'LOCAL_ONLY'
        ? 'LOCAL'
        : feature?.class === 'REMOTE_REQUIRED'
          ? 'REMOTE'
          : 'SPLIT';
  const auditContext = createAuditRecord({
    feature: featureName,
    route: blocked ? 'BLOCKED' : (context?.route ?? defaultRoute),
    reason: blocked
      ? 'Request blocked by the privacy guard.'
      : (context?.reason ??
        (isSessionRequest
          ? 'Anonymous session setup.'
          : isPolicyRequest
            ? 'Signed policy fetch.'
            : 'Guarded request to server.')),
    fieldsCollected: context?.fieldsCollected ?? Object.keys(feature?.inputs ?? {}),
    fieldsSent: blocked ? [] : getRequestFields(url, body),
    transforms: context?.transforms ?? feature?.transforms ?? [],
    bytesTraditional: context?.bytesTraditional ?? 0,
    bytesSent: blocked ? 0 : new TextEncoder().encode(body ?? '').byteLength,
    timestamp: Date.now()
  });
  await appendAuditRecord(auditContext);
}

function guardErrorWithAuditFailure(error: unknown): Error {
  const reason =
    error instanceof Error && error.message.startsWith('Payload guard blocked:')
      ? error.message
      : 'Payload guard blocked: request validation failed';
  return new Error(`${reason}; encrypted audit record could not be saved.`);
}

async function blockUnsupportedBody(
  url: string,
  featureId: string | undefined,
  context: AuditRequestContext | undefined
): Promise<never> {
  try {
    await writeRequestAudit(url, null, featureId, context, true);
  } catch {
    return recordBlock(
      'unsupported serialized body type; encrypted audit record could not be saved',
      featureId ?? null,
      url
    );
  }
  return recordBlock('unsupported serialized body type', featureId ?? null, url);
}

export function installGlobalFetchGuard(): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const requestUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const request = input instanceof Request ? input : undefined;
    const method = init?.method ?? request?.method;
    const headers = new Headers(init?.headers ?? request?.headers);
    const featureId = headers.get('X-Datashadow-Feature') ?? undefined;
    const consent = headers.get('X-Datashadow-Consent') === 'true';
    const policyProof = headers.get('X-Datashadow-Policy-Proof') ?? undefined;
    let body: string | null = null;
    if (typeof init?.body === 'string') {
      body = init.body;
    } else if (typeof request?.body === 'string') {
      body = request.body;
    }
    if (
      (init?.body !== undefined &&
        init.body !== null &&
        typeof init.body !== 'string' &&
        !(init.body instanceof URLSearchParams)) ||
      (request?.body !== null && request?.body !== undefined && init?.body === undefined)
    ) {
      return blockUnsupportedBody(requestUrl, featureId, undefined);
    }
    if (init?.body instanceof URLSearchParams) body = init.body.toString();
    try {
      checkPayloadGuard({
        url: requestUrl,
        method,
        body,
        featureId,
        consent,
        policyProof,
        headers
      });
    } catch (error) {
      try {
        await writeRequestAudit(requestUrl, body, featureId, undefined, true);
      } catch {
        throw guardErrorWithAuditFailure(error);
      }
      throw error;
    }
    await writeRequestAudit(requestUrl, body, featureId, undefined, false);
    return nativeFetch(input, init);
  }) as typeof globalThis.fetch;
}

export async function guardedFetch(
  input: string,
  init?: GuardedRequestInit
): Promise<Response> {
  let body: string | null = null;
  if (typeof init?.body === 'string') {
    body = init.body;
  } else if (init?.body instanceof URLSearchParams) {
    body = init.body.toString();
  } else if (init?.body !== null && init?.body !== undefined) {
    return blockUnsupportedBody(input, init.featureId, init.audit);
  }

  const headers = new Headers(init?.headers);
  const featureId = init?.featureId;
  try {
    checkPayloadGuard({
      url: input,
      method: init?.method,
      body,
      featureId,
      consent: init?.consent,
      policyProof: init?.policyProof,
      headers
    });
  } catch (error) {
    try {
      await writeRequestAudit(input, body, featureId, init?.audit, true);
    } catch {
      throw guardErrorWithAuditFailure(error);
    }
    throw error;
  }
  await writeRequestAudit(input, body, featureId, init?.audit, false);
  if (featureId) {
    headers.set('X-Datashadow-Feature', featureId);
    headers.set('X-Datashadow-Consent', init?.consent === true ? 'true' : 'false');
    if (init?.policyProof) {
      headers.set('X-Datashadow-Policy-Proof', init.policyProof);
    }
  }
  const requestInit = { ...init };
  delete requestInit.featureId;
  delete requestInit.consent;
  delete requestInit.policyProof;
  delete requestInit.audit;
  return nativeFetch(input, { ...requestInit, headers, body });
}
