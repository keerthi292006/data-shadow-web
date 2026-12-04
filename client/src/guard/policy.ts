import featureManifest from '../../../server/manifests/features.json';

export interface SignedPolicyEnvelope {
  readonly policy: unknown;
  readonly algorithm: 'ECDSA-P256-SHA256';
  readonly signature: string;
  readonly publicKey: string;
}

declare const verifiedPolicyProofBrand: unique symbol;
export type VerifiedPolicyProof = string & {
  readonly [verifiedPolicyProofBrand]: true;
};

const POLICY_CACHE_KEY = 'datashadow.signed-policy.v1';
const POLICY_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const verifiedProofs = new Set<string>();
const configuredPublicKey = import.meta.env.VITE_POLICY_SIGNING_PUBLIC_KEY ?? '';

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function copyToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function encodeBase64(value: Uint8Array): string {
  let binary = '';
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new Error('Policy contains unsupported data.');
    return serialized;
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0
  );
  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
    .join(',')}}`;
}

export async function getLocalFeatureManifestHash(): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    copyToArrayBuffer(new TextEncoder().encode(canonicalJson(featureManifest)))
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
}

async function verifyManifestBinding(policy: unknown): Promise<void> {
  if (
    typeof policy !== 'object' ||
    policy === null ||
    !('featureManifestSha256' in policy) ||
    typeof policy.featureManifestSha256 !== 'string'
  ) {
    throw new Error('Signed policy does not bind the feature manifest.');
  }
  if (policy.featureManifestSha256 !== (await getLocalFeatureManifestHash())) {
    throw new Error('Signed policy does not match the local feature manifest.');
  }
}

function parseEnvelope(value: unknown): SignedPolicyEnvelope {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('policy' in value) ||
    !('algorithm' in value) ||
    value.algorithm !== 'ECDSA-P256-SHA256' ||
    !('signature' in value) ||
    typeof value.signature !== 'string' ||
    !('publicKey' in value) ||
    typeof value.publicKey !== 'string'
  ) {
    throw new Error('Signed policy response is invalid.');
  }
  return value as SignedPolicyEnvelope;
}

export async function verifyPolicyEnvelope(
  value: unknown,
  trustedPublicKey = configuredPublicKey
): Promise<VerifiedPolicyProof> {
  if (!trustedPublicKey) {
    throw new Error(
      'Policy verification key is not configured; remote requests are disabled.'
    );
  }
  const envelope = parseEnvelope(value);
  if (envelope.publicKey !== trustedPublicKey) {
    throw new Error('Signed policy key does not match the configured trust anchor.');
  }

  let publicKey: CryptoKey;
  let signature: Uint8Array;
  try {
    publicKey = await crypto.subtle.importKey(
      'raw',
      copyToArrayBuffer(decodeBase64(trustedPublicKey)),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );
    signature = decodeBase64(envelope.signature);
  } catch {
    throw new Error('Signed policy key or signature encoding is invalid.');
  }
  if (signature.byteLength !== 64) {
    throw new Error('Signed policy signature has an invalid length.');
  }

  let verified = false;
  try {
    verified = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      copyToArrayBuffer(signature),
      new TextEncoder().encode(canonicalJson(envelope.policy))
    );
  } catch {
    throw new Error('Signed policy could not be verified.');
  }
  if (!verified) throw new Error('Signed policy signature is invalid.');
  await verifyManifestBinding(envelope.policy);

  const proof = encodeBase64(new TextEncoder().encode(JSON.stringify(envelope)));
  verifiedProofs.add(proof);
  return proof as VerifiedPolicyProof;
}

export async function verifyPolicyProof(proof: string): Promise<VerifiedPolicyProof> {
  if (proof.length === 0 || proof.length > 16_384) {
    throw new Error('Signed policy proof has an invalid size.');
  }
  let envelope: unknown;
  try {
    envelope = JSON.parse(new TextDecoder().decode(decodeBase64(proof)));
  } catch {
    throw new Error('Signed policy proof is malformed.');
  }
  return verifyPolicyEnvelope(envelope);
}

export function isVerifiedPolicyProof(
  proof: string | undefined
): proof is VerifiedPolicyProof {
  return proof !== undefined && verifiedProofs.has(proof);
}

export function cacheVerifiedPolicyProof(proof: VerifiedPolicyProof): void {
  if (!isVerifiedPolicyProof(proof)) {
    throw new Error('Cannot cache an unverified policy proof.');
  }
  try {
    localStorage.setItem(
      POLICY_CACHE_KEY,
      JSON.stringify({ proof, cachedAt: Date.now() })
    );
  } catch {
    throw new Error('Verified policy could not be cached for offline use.');
  }
}

export function readCachedPolicyProof(): string | null {
  try {
    const cached = localStorage.getItem(POLICY_CACHE_KEY);
    if (cached === null) return null;
    const value: unknown = JSON.parse(cached);
    if (
      typeof value !== 'object' ||
      value === null ||
      !('proof' in value) ||
      typeof value.proof !== 'string' ||
      !('cachedAt' in value) ||
      typeof value.cachedAt !== 'number' ||
      !Number.isFinite(value.cachedAt)
    ) {
      throw new Error('Cached signed policy is malformed.');
    }
    if (Date.now() - value.cachedAt > POLICY_CACHE_TTL_MS) {
      localStorage.removeItem(POLICY_CACHE_KEY);
      return null;
    }
    return value.proof;
  } catch {
    throw new Error('Cached signed policy is unavailable or invalid.');
  }
}
