import {
  getLocalFeatureManifestHash,
  verifyPolicyEnvelope,
  type VerifiedPolicyProof
} from './policy';

export interface TestSignedPolicy {
  readonly envelope: {
    readonly policy: Readonly<Record<string, number | string>>;
    readonly algorithm: 'ECDSA-P256-SHA256';
    readonly signature: string;
    readonly publicKey: string;
  };
  readonly publicKey: string;
  readonly proof: VerifiedPolicyProof;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export async function createTestSignedPolicy(): Promise<TestSignedPolicy> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const policy = {
    version: 1,
    featureManifestSha256: await getLocalFeatureManifestHash()
  };
  const publicKey = toBase64(
    new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      pair.privateKey,
      new TextEncoder().encode(
        `{"featureManifestSha256":"${policy.featureManifestSha256}","version":1}`
      )
    )
  );
  const envelope = {
    policy,
    algorithm: 'ECDSA-P256-SHA256' as const,
    signature: toBase64(signature),
    publicKey
  };
  return {
    envelope,
    publicKey,
    proof: await verifyPolicyEnvelope(envelope, publicKey)
  };
}

export async function createTestPolicyProof(): Promise<VerifiedPolicyProof> {
  return (await createTestSignedPolicy()).proof;
}
