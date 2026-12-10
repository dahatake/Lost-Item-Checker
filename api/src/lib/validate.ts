import type { Sealed } from './store';

const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;

export const LIMITS = {
  photoB64: 2_400_000, // encrypted photo (~1.7 MB binary)
  thumbB64: 200_000,
  labelB64: 2_000,
  titleB64: 1_000,
  analyzeImageB64: 3_000_000,
  photosPerStay: 40,
  itemsPerStay: 300,
};

export function isId(v: unknown): v is string {
  return typeof v === 'string' && ID_RE.test(v);
}

export function isSealed(v: unknown, maxB64: number): v is Sealed {
  if (!v || typeof v !== 'object') return false;
  const s = v as Record<string, unknown>;
  if (typeof s.iv !== 'string' || typeof s.ct !== 'string') return false;
  if (s.iv.length !== 16 || !B64_RE.test(s.iv)) return false; // 12-byte IV
  if (s.ct.length < 24 || s.ct.length > maxB64 || s.ct.length % 4 !== 0 || !B64_RE.test(s.ct)) return false;
  return true;
}

export function sealed(v: Sealed): Sealed {
  return { iv: v.iv, ct: v.ct };
}

export function isProb(v: unknown): v is number | null {
  return v === null || v === undefined || (typeof v === 'number' && v >= 0 && v <= 1);
}
