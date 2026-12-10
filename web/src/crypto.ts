// Client-side end-to-end encryption.
// Each stay has its own AES-256-GCM key, generated in the browser as NON-EXTRACTABLE and kept only in
// IndexedDB on this device. The server (and anyone with database access) only ever sees ciphertext.
// Deleting the key makes every remaining copy (backups, replicas) unreadable (crypto-shredding).

export interface Sealed {
  iv: string;
  ct: string;
}

export type Purpose = 'title' | 'label' | 'photo' | 'thumb';

const enc = new TextEncoder();
const dec = new TextDecoder();

export function toB64(bytes: Uint8Array): string {
  let s = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)));
  }
  return btoa(s);
}

export function fromB64(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function newKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// The purpose is bound as additional authenticated data so ciphertexts cannot be swapped between fields.
export async function seal(key: CryptoKey, purpose: Purpose, data: Uint8Array<ArrayBuffer>): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(purpose) }, key, data);
  return { iv: toB64(iv), ct: toB64(new Uint8Array(ct)) };
}

export async function open(key: CryptoKey, purpose: Purpose, s: Sealed): Promise<Uint8Array<ArrayBuffer>> {
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64(s.iv), additionalData: enc.encode(purpose) },
    key,
    fromB64(s.ct),
  );
  return new Uint8Array(pt);
}

export const sealJson = (key: CryptoKey, purpose: Purpose, v: unknown) => seal(key, purpose, enc.encode(JSON.stringify(v)));
export const openJson = async <T>(key: CryptoKey, purpose: Purpose, s: Sealed): Promise<T> =>
  JSON.parse(dec.decode(await open(key, purpose, s))) as T;

// ---- IndexedDB key store --------------------------------------------------------------------

interface KeyRecord {
  stayId: string;
  key: CryptoKey;
  expiresAt: number;
}

const DB = 'lic-keys';
const STORE = 'keys';
let ownerPrefix = '';

export function setVaultOwner(owner: string): void {
  ownerPrefix = `${owner}/`;
}

function scopedId(stayId: string): string {
  if (!ownerPrefix) throw new Error('暗号鍵の所有者が設定されていません。');
  return `${ownerPrefix}${stayId}`;
}

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'stayId' });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = d.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  } finally {
    d.close();
  }
}

export async function saveKey(stayId: string, key: CryptoKey, expiresAt: number): Promise<void> {
  await tx('readwrite', (s) => s.put({ stayId: scopedId(stayId), key, expiresAt } satisfies KeyRecord));
}

export async function loadKey(stayId: string): Promise<CryptoKey | null> {
  const rec = (await tx('readonly', (s) => s.get(scopedId(stayId)))) as KeyRecord | undefined;
  if (!rec) return null;
  if (rec.expiresAt <= Date.now()) {
    await deleteKey(stayId);
    return null;
  }
  return rec.key;
}

export async function updateKeyExpiry(stayId: string, expiresAt: number): Promise<void> {
  const rec = (await tx('readonly', (s) => s.get(scopedId(stayId)))) as KeyRecord | undefined;
  if (rec) await saveKey(stayId, rec.key, expiresAt);
}

export async function deleteKey(stayId: string): Promise<void> {
  await tx('readwrite', (s) => s.delete(scopedId(stayId)));
}

/** Removes keys of expired stays and of stays that no longer exist on the server. */
export async function purgeKeys(liveStayIds: Set<string> | null): Promise<number> {
  const all = (await tx('readonly', (s) => s.getAll())) as KeyRecord[];
  const now = Date.now();
  let n = 0;
  for (const r of all) {
    if (r.expiresAt <= now || (liveStayIds && r.stayId.startsWith(ownerPrefix) && !liveStayIds.has(r.stayId.slice(ownerPrefix.length)))) {
      await tx('readwrite', (s) => s.delete(r.stayId));
      n++;
    }
  }
  return n;
}

export async function deleteAllKeys(): Promise<void> {
  if (!ownerPrefix) throw new Error('暗号鍵の所有者が設定されていません。');
  const all = (await tx('readonly', (s) => s.getAll())) as KeyRecord[];
  for (const r of all.filter((r) => r.stayId.startsWith(ownerPrefix))) {
    await tx('readwrite', (s) => s.delete(r.stayId));
  }
}

export async function requestPersistence(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}
