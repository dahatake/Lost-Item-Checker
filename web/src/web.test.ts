import { describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import { buildConfig } from '../scripts/gen-swa-config.mjs';
import { deleteAllKeys, fromB64, loadKey, newKey, open, openJson, purgeKeys, saveKey, seal, sealJson, setVaultOwner, toB64 } from './crypto';
import { fitSize } from './image';
import { addDays, checkOrder, cleanLabel, nights, remainingText, todayIn } from './logic';

describe('crypto', () => {
  it('isolates keys and cleanup between logged-in accounts', async () => {
    setVaultOwner('github:alice');
    await saveKey('alice-stay', await newKey(), Date.now() + 60_000);
    setVaultOwner('github:bob');
    await saveKey('bob-stay', await newKey(), Date.now() + 60_000);
    expect(await loadKey('alice-stay')).toBeNull();
    await purgeKeys(new Set(['bob-stay']));
    await deleteAllKeys();
    expect(await loadKey('bob-stay')).toBeNull();
    setVaultOwner('github:alice');
    expect(await loadKey('alice-stay')).not.toBeNull();
    await saveKey('expired', await newKey(), Date.now() - 1);
    expect(await loadKey('expired')).toBeNull();
    await deleteAllKeys();
  });
  it('round-trips and produces API-valid sealed payloads', async () => {
    const key = await newKey();
    const s = await sealJson(key, 'label', { name: '充電器', where: '机' });
    expect(s.iv).toMatch(/^[A-Za-z0-9+/]{16}$/);
    expect(s.ct.length % 4).toBe(0);
    expect(atob(s.ct)).not.toContain('充電器');
    expect(await openJson(key, 'label', s)).toEqual({ name: '充電器', where: '机' });
  });
  it('uses a fresh IV per message', async () => {
    const key = await newKey();
    const a = await sealJson(key, 'title', 'x');
    const b = await sealJson(key, 'title', 'x');
    expect(a.iv).not.toBe(b.iv);
    expect(a.ct).not.toBe(b.ct);
  });
  it('keys are non-extractable', async () => {
    await expect(crypto.subtle.exportKey('raw', await newKey())).rejects.toThrow();
  });
  it('rejects tampering, wrong key and swapped fields', async () => {
    const key = await newKey();
    const s = await seal(key, 'photo', new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]));
    const ct = fromB64(s.ct);
    ct[0] ^= 1;
    await expect(open(key, 'photo', { iv: s.iv, ct: toB64(ct) })).rejects.toThrow();
    await expect(open(await newKey(), 'photo', s)).rejects.toThrow();
    await expect(open(key, 'thumb', s)).rejects.toThrow();
    expect(Array.from(await open(key, 'photo', s))).toEqual([0xff, 0xd8, 0xff, 1, 2, 3]);
  });
  it('base64 handles large buffers', () => {
    const big = new Uint8Array(1_000_000).map((_, i) => i % 251);
    expect(fromB64(toB64(big))).toEqual(big);
  });
});

describe('logic', () => {
  it('dates', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(nights('2026-12-10', '2026-12-12')).toBe(2);
    expect(todayIn('Asia/Tokyo', Date.parse('2026-12-10T16:00:00Z'))).toBe('2026-12-11');
  });
  it('remaining text', () => {
    expect(remainingText(1000, 2000)).toBe('削除済み');
    expect(remainingText(3 * 86_400_000, 0)).toBe('あと3日で自動削除');
    expect(remainingText(5 * 3_600_000, 0)).toBe('あと5時間で自動削除');
  });
  it('departure check puts unchecked valuables first', () => {
    const it = (id: string, checked: boolean, valuableProb: number | null, createdAt: number) => ({ id, checked, valuableProb, createdAt });
    const ordered = checkOrder([it('a', false, 0.1, 1), it('b', true, 0.9, 2), it('c', false, 0.8, 3), it('d', false, null, 0)]);
    expect(ordered.map((x) => x.id)).toEqual(['c', 'a', 'd', 'b']);
  });
  it('cleans labels', () => {
    expect(cleanLabel({ name: '  ', where: 'x' })).toBeNull();
    expect(cleanLabel({ name: ' 財布 ', where: ' ' })).toEqual({ name: '財布' });
  });
});

describe('image sizing', () => {
  it('fits within Decision limits', () => {
    expect(fitSize(4032, 3024, 1568, 280)).toEqual({ w: 1568, h: 1176 });
    expect(fitSize(800, 600, 1568, 280)).toEqual({ w: 800, h: 600 });
    expect(fitSize(8000, 400, 1568, 280)).toEqual({ w: 1568, h: 280 });
  });
});

describe('SWA config generation', () => {
  it('keeps managed GitHub and blocks Microsoft even with a legacy setting', () => {
    const r = buildConfig({ AAD_CLIENT_ID: 'legacy' });
    expect(r.mode).toBe('prebuilt');
    expect(r.config.auth).toBeUndefined();
    expect(r.providers.map((p: { id: string }) => p.id)).toEqual(['github']);
    expect(r.config.routes).toContainEqual({ route: '/.auth/login/aad', statusCode: 404 });
    expect(r.config.routes).toContainEqual({ route: '/api/*', allowedRoles: ['authenticated'] });
    expect(r.config.globalHeaders['Content-Security-Policy']).toContain("frame-ancestors 'none'");
  });
  it('configures registered social providers without serializing credentials', () => {
    const r = buildConfig({
      LINE_CLIENT_ID: 'l', AAD_CLIENT_ID: 'a', GITHUB_CLIENT_ID: 'h', FACEBOOK_APP_ID: 'f', TWITTER_CONSUMER_KEY: 't',
    });
    expect(r.mode).toBe('custom');
    const idp = r.config.auth.identityProviders;
    expect(r.providers.map((p: { id: string }) => p.id)).toEqual(['github', 'line', 'twitter', 'facebook']);
    expect(idp.azureActiveDirectory).toBeUndefined();
    expect(idp.facebook.registration.appSecretSettingName).toBe('FACEBOOK_APP_SECRET');
    expect(idp.twitter.registration.consumerSecretSettingName).toBe('TWITTER_CONSUMER_SECRET');
    expect(idp.customOpenIdConnectProviders.line.registration.openIdConnectConfiguration.wellKnownOpenIdConfiguration).toContain('access.line.me');
    expect(JSON.stringify(r.config)).not.toMatch(/"l"|"a"|"h"|"f"|"t"/);
  });
  it('fails rather than silently dropping GitHub when adding a provider', () => {
    expect(() => buildConfig({ FACEBOOK_APP_ID: 'f' })).toThrow(/GITHUB_CLIENT_ID/);
  });
});
