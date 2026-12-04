import { webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cacheVerifiedPolicyProof,
  isVerifiedPolicyProof,
  readCachedPolicyProof,
  verifyPolicyEnvelope,
  verifyPolicyProof
} from './policy';
import { createTestSignedPolicy } from './testPolicy';

afterEach(() => {
  localStorage.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('signed policy verification', () => {
  it('accepts a P-256 signature from the configured trust anchor', async () => {
    const signedPolicy = await createTestSignedPolicy();
    expect(isVerifiedPolicyProof(signedPolicy.proof)).toBe(true);
  });

  it('rejects tampered policy content, unpinned keys, bad encodings, and missing manifest hashes', async () => {
    const signedPolicy = await createTestSignedPolicy();
    const tampered = {
      ...signedPolicy.envelope,
      policy: { ...signedPolicy.envelope.policy, version: 2 }
    };

    await expect(verifyPolicyEnvelope(tampered, signedPolicy.publicKey)).rejects.toThrow(
      /signature is invalid/
    );
    await expect(
      verifyPolicyEnvelope(signedPolicy.envelope, `${signedPolicy.publicKey}A`)
    ).rejects.toThrow(/trust anchor/);
    await expect(verifyPolicyEnvelope(signedPolicy.envelope, '')).rejects.toThrow(
      /not configured/
    );
    await expect(verifyPolicyEnvelope(null, signedPolicy.publicKey)).rejects.toThrow(
      /response is invalid/
    );

    await expect(
      verifyPolicyEnvelope(
        { ...signedPolicy.envelope, signature: 'AAAA' },
        signedPolicy.publicKey
      )
    ).rejects.toThrow(/invalid length/);

    await expect(
      verifyPolicyEnvelope(
        { ...signedPolicy.envelope, signature: '!!!invalid-base64!!!' },
        signedPolicy.publicKey
      )
    ).rejects.toThrow(/encoding is invalid/);

    // Valid signature on a policy missing featureManifestSha256 must fail manifest binding
    const keyPair = await webcrypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    );
    const rawPub = new Uint8Array(
      await webcrypto.subtle.exportKey('raw', keyPair.publicKey)
    );
    const pubB64 = Buffer.from(rawPub).toString('base64');
    const unsignedPolicy = { version: 1 };
    const sig = await webcrypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      keyPair.privateKey,
      new TextEncoder().encode(JSON.stringify(unsignedPolicy))
    );
    await expect(
      verifyPolicyEnvelope(
        {
          policy: unsignedPolicy,
          algorithm: 'ECDSA-P256-SHA256',
          signature: Buffer.from(new Uint8Array(sig)).toString('base64'),
          publicKey: pubB64
        },
        pubB64
      )
    ).rejects.toThrow(/bind the feature manifest/);

    const wrongHashPolicy = { featureManifestSha256: '0'.repeat(64) };
    const sig2 = await webcrypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      keyPair.privateKey,
      new TextEncoder().encode(JSON.stringify(wrongHashPolicy))
    );
    await expect(
      verifyPolicyEnvelope(
        {
          policy: wrongHashPolicy,
          algorithm: 'ECDSA-P256-SHA256',
          signature: Buffer.from(new Uint8Array(sig2)).toString('base64'),
          publicKey: pubB64
        },
        pubB64
      )
    ).rejects.toThrow(/does not match/);
  });

  it('caches, reads, expires, and rejects malformed policy proofs', async () => {
    const signedPolicy = await createTestSignedPolicy();

    expect(readCachedPolicyProof()).toBeNull();
    expect(() =>
      cacheVerifiedPolicyProof(
        'unverified' as unknown as Parameters<typeof cacheVerifiedPolicyProof>[0]
      )
    ).toThrow(/unverified policy proof/);

    cacheVerifiedPolicyProof(signedPolicy.proof);
    expect(readCachedPolicyProof()).toBe(signedPolicy.proof);

    // Expired entry (> 24h) clears and returns null
    const expired = {
      proof: signedPolicy.proof,
      cachedAt: Date.now() - 25 * 60 * 60 * 1000
    };
    localStorage.setItem('datashadow.signed-policy.v1', JSON.stringify(expired));
    expect(readCachedPolicyProof()).toBeNull();

    // Malformed cache throws
    localStorage.setItem('datashadow.signed-policy.v1', '{bad-json');
    expect(() => readCachedPolicyProof()).toThrow(/unavailable or invalid/);

    localStorage.setItem('datashadow.signed-policy.v1', JSON.stringify({ proof: 123 }));
    expect(() => readCachedPolicyProof()).toThrow(/unavailable or invalid/);

    await expect(verifyPolicyProof('')).rejects.toThrow(/invalid size/);
    await expect(verifyPolicyProof('x'.repeat(16_385))).rejects.toThrow(/invalid size/);
    await expect(verifyPolicyProof('not-base64-json!!')).rejects.toThrow(/malformed/);

    // verifyPolicyProof succeeds when VITE_POLICY_SIGNING_PUBLIC_KEY is configured
    vi.resetModules();
    const { createTestSignedPolicy: createWithEnv } = await import('./testPolicy');
    const fresh = await createWithEnv();
    vi.stubEnv('VITE_POLICY_SIGNING_PUBLIC_KEY', fresh.publicKey);
    vi.resetModules();
    const freshPolicyMod = await import('./policy');
    const verified = await freshPolicyMod.verifyPolicyProof(fresh.proof);
    expect(freshPolicyMod.isVerifiedPolicyProof(verified)).toBe(true);
  });
});
