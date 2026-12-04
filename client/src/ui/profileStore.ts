import Dexie, { type Table } from 'dexie';
import { createVaultKey } from '../transforms';

interface StoredKey {
  readonly id: 'profile-key';
  readonly key: CryptoKey;
}

interface EncryptedProfile {
  readonly id: string;
  readonly updatedAt: number;
  readonly algorithm: 'AES-GCM';
  readonly iv: ArrayBuffer;
  readonly ciphertext: ArrayBuffer;
}

class ProfileDatabase extends Dexie {
  keys!: Table<StoredKey, string>;
  profiles!: Table<EncryptedProfile, string>;

  constructor() {
    super('datashadow-profile-v1');
    this.version(1).stores({
      keys: 'id',
      profiles: 'id, updatedAt'
    });
  }
}

const database = new ProfileDatabase();
let keyPromise: Promise<CryptoKey> | undefined;

async function getProfileKey(): Promise<CryptoKey> {
  keyPromise ??= (async () => {
    const stored = await database.keys.get('profile-key');
    if (stored) {
      if (
        stored.key.extractable ||
        stored.key.algorithm.name !== 'AES-GCM' ||
        !stored.key.usages.includes('encrypt') ||
        !stored.key.usages.includes('decrypt')
      ) {
        throw new Error('Stored profile key is invalid; refusing plaintext storage.');
      }
      return stored.key;
    }

    const key = await createVaultKey();
    await database.keys.put({ id: 'profile-key', key });
    return key;
  })().catch((error: unknown) => {
    keyPromise = undefined;
    throw error;
  });
  return keyPromise;
}

export async function saveEncryptedProfile(
  featureId: string,
  profile: Readonly<Record<string, unknown>>
): Promise<void> {
  if (!globalThis.crypto?.subtle || !globalThis.indexedDB) {
    throw new Error('Encrypted profile storage is unavailable in this browser.');
  }
  const key = await getProfileKey();
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(profile));
  const ciphertext = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plaintext
  );
  await database.profiles.put({
    id: featureId,
    updatedAt: Date.now(),
    algorithm: 'AES-GCM',
    iv: iv.buffer,
    ciphertext
  });
}

export async function loadEncryptedProfile<T>(featureId: string): Promise<T | null> {
  const stored = await database.profiles.get(featureId);
  if (!stored) return null;
  const key = await getProfileKey();
  const plaintext = await globalThis.crypto.subtle.decrypt(
    { name: stored.algorithm, iv: new Uint8Array(stored.iv) },
    key,
    stored.ciphertext
  );
  return JSON.parse(new TextDecoder().decode(plaintext)) as T;
}

export async function getStoredProfileMetadata(
  featureId: string
): Promise<{ readonly updatedAt: number; readonly algorithm: 'AES-GCM' } | null> {
  const stored = await database.profiles.get(featureId);
  return stored ? { updatedAt: stored.updatedAt, algorithm: stored.algorithm } : null;
}
