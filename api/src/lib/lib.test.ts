import { describe, expect, it } from 'vitest';
import { applyDecisions, bucketOf, buildDecisionRequest } from './ai';
import { authorize, ownerKey, parsePrincipal, policyFromEnv } from './auth';
import { expiredBlobs, ORPHAN_GRACE_MS, parseExpires } from './retention';
import { stayExpiryMs, validateStayDates } from './ttl';
import { isSealed } from './validate';

const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');
const policy = policyFromEnv({} as NodeJS.ProcessEnv);
const principal = (identityProvider: string, userDetails: string) =>
  parsePrincipal(enc({ identityProvider, userId: 'u1', userDetails, userRoles: ['anonymous', 'authenticated'] }));

describe('authorize', () => {
  it('allows social providers for anyone', () => {
    for (const p of ['github', 'google', 'apple', 'twitter', 'facebook', 'line']) {
      expect(authorize(principal(p, 'someone'), policy).ok).toBe(true);
    }
  });
  it('rejects existing Entra sessions even if a stale configuration allows aad', () => {
    const stale = policyFromEnv({ ALLOWED_AAD_DOMAINS: 'microsoft.com', ALLOWED_SOCIAL_PROVIDERS: 'aad,github' });
    expect(authorize(principal('aad', 'Alice@Microsoft.com'), stale)).toMatchObject({
      ok: false, status: 403, reason: 'provider_not_allowed',
    });
  });
  it('rejects missing, malformed and unauthenticated principals', () => {
    expect(authorize(parsePrincipal(undefined), policy)).toMatchObject({ ok: false, status: 401 });
    expect(authorize(parsePrincipal('not-base64-json'), policy)).toMatchObject({ ok: false, status: 401 });
    const anon = parsePrincipal(enc({ identityProvider: 'github', userId: 'u', userDetails: 'x', userRoles: ['anonymous'] }));
    expect(authorize(anon, policy)).toMatchObject({ ok: false, status: 401 });
  });
  it('rejects unknown providers', () => {
    expect(authorize(principal('someidp', 'x'), policy)).toMatchObject({ ok: false, status: 403 });
  });
  it('qualifies the partition key with the provider', () => {
    expect(ownerKey(principal('github', 'x')!)).toBe('github:u1');
  });
});

describe('stay expiry / ttl', () => {
  it('expires at local midnight after the check-out day', () => {
    // 2026-12-12 24:00 JST == 2026-12-12T15:00Z
    expect(new Date(stayExpiryMs('2026-12-12', 'Asia/Tokyo')).toISOString()).toBe('2026-12-12T15:00:00.000Z');
    expect(new Date(stayExpiryMs('2026-12-12', 'America/Los_Angeles')).toISOString()).toBe('2026-12-13T08:00:00.000Z');
  });
  it('handles DST transitions', () => {
    // US DST ends 2026-11-01; midnight of 11-02 is PST (UTC-8)
    expect(new Date(stayExpiryMs('2026-11-01', 'America/New_York')).toISOString()).toBe('2026-11-02T05:00:00.000Z');
    // Europe DST starts 2026-03-29; midnight of 03-30 is CEST (UTC+2)
    expect(new Date(stayExpiryMs('2026-03-29', 'Europe/Paris')).toISOString()).toBe('2026-03-29T22:00:00.000Z');
  });
  it('uses the first instant of the next day when midnight is skipped or repeated', () => {
    expect(new Date(stayExpiryMs('2026-09-05', 'America/Santiago')).toISOString()).toBe('2026-09-06T04:00:00.000Z');
    expect(new Date(stayExpiryMs('2026-10-31', 'America/Havana')).toISOString()).toBe('2026-11-01T04:00:00.000Z');
  });
  it('validates dates', () => {
    const now = Date.parse('2026-12-10T10:00:00Z');
    expect(validateStayDates('2026-12-10', '2026-12-12', 'Asia/Tokyo', now).ok).toBe(true);
    expect(validateStayDates('2026-12-12', '2026-12-10', 'Asia/Tokyo', now)).toEqual({ ok: false, error: 'checkout_before_checkin' });
    expect(validateStayDates('2026-12-01', '2026-12-09', 'Asia/Tokyo', now)).toEqual({ ok: false, error: 'checkout_in_past' });
    expect(validateStayDates('2026-12-10', '2027-01-20', 'Asia/Tokyo', now)).toEqual({ ok: false, error: 'stay_too_long' });
    expect(validateStayDates('2026-02-30', '2026-12-12', 'Asia/Tokyo', now)).toEqual({ ok: false, error: 'invalid_date' });
    expect(validateStayDates('2026-12-10', '2026-12-12', 'Mars/Base', now)).toEqual({ ok: false, error: 'invalid_time_zone' });
  });
  it('uses the stay time zone for "today"', () => {
    // 2026-12-10T16:00Z is already 12-11 in Tokyo but still 12-10 in Los Angeles
    const now = Date.parse('2026-12-10T16:00:00Z');
    expect(validateStayDates('2026-12-09', '2026-12-10', 'Asia/Tokyo', now).ok).toBe(false);
    expect(validateStayDates('2026-12-09', '2026-12-10', 'America/Los_Angeles', now).ok).toBe(true);
  });
});

describe('decision gate', () => {
  it('never hides an item unless the hotel probability is high', () => {
    expect(bucketOf(0.7, 0.2)).toBe('suggested');
    expect(bucketOf(0.1, 0.62)).toBe('review');
    expect(bucketOf(0.05, 0.9)).toBe('fixture');
    expect(bucketOf(null, null)).toBe('suggested');
  });
  it('maps answers back to candidates and builds an image-referencing request', () => {
    const cands = [{ name: '財布', nameEn: 'wallet', where: '机', category: 'wallet_cards' }];
    const req = buildDecisionRequest(cands, '/9j/AAAA');
    expect(String(req.state)).toContain('image:room.jpg');
    expect(Object.keys(req.questions as object)).toEqual(['own_0', 'val_0']);
    const [s] = applyDecisions(cands, {
      own_0: { type: 'choice', probabilities: { guest: 0.9, hotel: 0.05, unknown: 0.05 } },
      val_0: { type: 'noul', noul: 0.8 },
    });
    expect(s).toMatchObject({ belongingProb: 0.9, hotelProb: 0.05, valuableProb: 0.8, bucket: 'suggested' });
  });
});

describe('sealed payload validation', () => {
  it('accepts AES-GCM shaped payloads only', () => {
    const iv = Buffer.alloc(12).toString('base64');
    const ct = Buffer.alloc(32).toString('base64');
    expect(isSealed({ iv, ct }, 1000)).toBe(true);
    expect(isSealed({ iv: 'short', ct }, 1000)).toBe(false);
    expect(isSealed({ iv, ct: 'plain text!' }, 1000)).toBe(false);
    expect(isSealed({ iv, ct }, 10)).toBe(false);
  });
});

describe('expiredBlobs', () => {
  const h = 'a'.repeat(64);
  const now = 10 * ORPHAN_GRACE_MS;
  const hour = 60 * 60 * 1000;
  const b = (name: string, expiresAt: number | null, lastModified = now - 2 * hour) => ({ name, expiresAt, lastModified });
  it('deletes blobs whose expiry has passed and keeps live stays intact', () => {
    const live = [b(`u/${h}/s/s1/stay.json`, now + 1), b(`u/${h}/s/s1/p/x.json`, now + 1), b(`u/${h}/s/s1/t/x.json`, now + 1)];
    const dead = [b(`u/${h}/s/s2/stay.json`, now), b(`u/${h}/s/s2/p/y.json`, now - 1), b(`u/${h}/q/2026-01-01.json`, now - 1)];
    expect(expiredBlobs([...live, ...dead], now).sort()).toEqual(dead.map((x) => x.name).sort());
  });
  it('deletes photos orphaned by a missing or expired stay.json after an hour', () => {
    const orphanOld = b(`u/${h}/s/s3/p/z.json`, now + 999);
    const orphanFresh = b(`u/${h}/s/s4/p/z.json`, now + 999, now - 1000);
    expect(expiredBlobs([orphanOld, orphanFresh], now)).toEqual([orphanOld.name]);
  });
  it('deletes blobs without expiry metadata only after the grace period', () => {
    const old = b('u/x/unknown', null, now - ORPHAN_GRACE_MS - 1);
    const fresh = b('u/x/unknown2', null, now - 1);
    expect(expiredBlobs([old, fresh], now)).toEqual([old.name]);
  });
  it('parses only plausible epoch-ms metadata', () => {
    expect(parseExpires({ expiresat: '1767225600000' })).toBe(1767225600000);
    expect(parseExpires({ expiresat: 'abc' })).toBeNull();
    expect(parseExpires(undefined)).toBeNull();
  });
});
