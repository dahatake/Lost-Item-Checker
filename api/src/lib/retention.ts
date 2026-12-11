/** Blob metadata key carrying the absolute expiry (epoch ms) of every data blob. */
export const EXPIRES_META = 'expiresat';

export interface BlobInfo {
  name: string;
  expiresAt: number | null; // null = metadata missing or unparsable
  lastModified: number; // epoch ms
}

/** Grace period for blobs without readable expiry metadata (e.g. an interrupted write). */
export const ORPHAN_GRACE_MS = 2 * 24 * 60 * 60 * 1000;

/**
 * Decides which blobs must be deleted now.
 * - Any blob whose expiry has passed.
 * - Any blob under a stay prefix (u/<h>/s/<id>/) whose stay.json is missing or expired
 *   (photos written before a failed stay update, or left after a partial cascade delete).
 * - Blobs without expiry metadata once they are older than the grace period.
 */
export function expiredBlobs(blobs: BlobInfo[], now: number): string[] {
  const liveStays = new Set<string>();
  for (const b of blobs) {
    const m = /^(u\/[0-9a-f]{64}\/s\/[^/]+\/)stay\.json$/.exec(b.name);
    if (m && b.expiresAt !== null && b.expiresAt > now) liveStays.add(m[1]);
  }
  const out: string[] = [];
  for (const b of blobs) {
    if (b.expiresAt === null) {
      if (now - b.lastModified > ORPHAN_GRACE_MS) out.push(b.name);
      continue;
    }
    if (b.expiresAt <= now) {
      out.push(b.name);
      continue;
    }
    const stay = /^(u\/[0-9a-f]{64}\/s\/[^/]+\/)/.exec(b.name);
    if (stay && !liveStays.has(stay[1]) && now - b.lastModified > 60 * 60 * 1000) out.push(b.name);
  }
  return out;
}

export function parseExpires(meta: Record<string, string> | undefined): number | null {
  const v = meta?.[EXPIRES_META];
  if (!v || !/^\d{10,16}$/.test(v)) return null;
  return Number(v);
}
