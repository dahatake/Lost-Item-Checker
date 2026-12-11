import { BlobServiceClient, ContainerClient } from '@azure/storage-blob';
import { DefaultAzureCredential } from '@azure/identity';
import { createHash } from 'node:crypto';
import { EXPIRES_META } from './retention';

export const credential = new DefaultAzureCredential();

let container: ContainerClient | undefined;
export function data(): ContainerClient {
  if (!container) {
    const svc = new BlobServiceClient(process.env.DATA_ACCOUNT_URL!, credential);
    container = svc.getContainerClient(process.env.DATA_CONTAINER ?? 'data');
  }
  return container;
}

/** Encrypted blob produced in the browser (AES-256-GCM). The server never sees the key. */
export interface Sealed {
  iv: string; // base64, 12 bytes
  ct: string; // base64 ciphertext+tag
}

export interface PhotoRef {
  id: string;
  createdAt: number;
}

export interface ItemDoc {
  id: string;
  photoId: string | null;
  label: Sealed;
  source: 'ai' | 'manual';
  belongingProb: number | null;
  valuableProb: number | null;
  checked: boolean;
  checkedAt: number | null;
  createdAt: number;
}

/** One blob per stay. Photos (ciphertext) and thumbnails live in separate blobs under the same prefix. */
export interface StayDoc {
  id: string;
  checkIn: string;
  checkOut: string;
  timeZone: string;
  title: Sealed;
  createdAt: number;
  expiresAt: number; // epoch ms
  photos: PhotoRef[];
  items: ItemDoc[];
}

export interface QuotaDoc {
  count: number;
}

/** Blob paths never contain the raw identity, only its hash. */
export const ownerPrefix = (owner: string) => `u/${createHash('sha256').update(owner).digest('hex')}/`;
export const stayPrefix = (owner: string, stayId: string) => `${ownerPrefix(owner)}s/${stayId}/`;
export const stayPath = (owner: string, stayId: string) => `${stayPrefix(owner, stayId)}stay.json`;
export const photoPath = (owner: string, stayId: string, photoId: string) => `${stayPrefix(owner, stayId)}p/${photoId}.json`;
export const thumbPath = (owner: string, stayId: string, photoId: string) => `${stayPrefix(owner, stayId)}t/${photoId}.json`;
export const quotaPath = (owner: string, day: string) => `${ownerPrefix(owner)}q/${day}.json`;

const statusOf = (e: unknown) => (e as { statusCode?: number })?.statusCode;

/** Reads a JSON blob together with the ETag of exactly the version that was read. */
export async function getJson<T>(path: string): Promise<{ value: T; etag: string } | null> {
  try {
    const res = await data().getBlockBlobClient(path).download();
    const chunks: Buffer[] = [];
    for await (const c of res.readableStreamBody!) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c as string));
    return { value: JSON.parse(Buffer.concat(chunks).toString('utf8')) as T, etag: res.etag! };
  } catch (e) {
    if (statusOf(e) === 404) return null;
    throw e;
  }
}

export interface PutOptions {
  expiresAt: number;
  ifMatch?: string;
  ifNoneMatch?: '*';
}

export async function putJson(path: string, value: unknown, o: PutOptions): Promise<void> {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  await data().getBlockBlobClient(path).upload(body, body.length, {
    blobHTTPHeaders: { blobContentType: 'application/json' },
    metadata: { [EXPIRES_META]: String(o.expiresAt) },
    conditions: { ifMatch: o.ifMatch, ifNoneMatch: o.ifNoneMatch },
  });
}

export async function deleteBlob(path: string): Promise<boolean> {
  const r = await data().getBlockBlobClient(path).deleteIfExists({ deleteSnapshots: 'include' });
  return r.succeeded;
}

export async function listPaths(prefix: string): Promise<string[]> {
  const out: string[] = [];
  for await (const b of data().listBlobsFlat({ prefix })) out.push(b.name);
  return out;
}

export async function deletePrefix(prefix: string): Promise<number> {
  let n = 0;
  for (const p of await listPaths(prefix)) if (await deleteBlob(p)) n++;
  return n;
}

export class ConflictError extends Error {
  statusCode = 409;
}

/**
 * Optimistic read-modify-write. `mutate` returns the new value, or a sentinel result to abort without writing.
 * Retries when another request changed the blob in between (HTTP 412).
 */
export async function update<T, R>(
  path: string,
  mutate: (current: T) => { value: T; expiresAt: number; result: R } | { abort: R },
  attempts = 6,
): Promise<R | null> {
  for (let i = 0; i < attempts; i++) {
    const cur = await getJson<T>(path);
    if (!cur) return null;
    const m = mutate(cur.value);
    if ('abort' in m) return m.abort;
    try {
      await putJson(path, m.value, { expiresAt: m.expiresAt, ifMatch: cur.etag });
      return m.result;
    } catch (e) {
      if (statusOf(e) === 412) {
        await new Promise((r) => setTimeout(r, 20 + Math.random() * 80 * (i + 1)));
        continue;
      }
      throw e;
    }
  }
  throw new ConflictError('too much contention');
}
