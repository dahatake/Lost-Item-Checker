import { app } from '@azure/functions';
import { analyzePhoto } from '../lib/ai';
import { err, json, readJson, secured } from '../lib/http';
import { deletePrefix, getJson, listPaths, ownerPrefix, putJson, QuotaDoc, quotaPath, StayDoc } from '../lib/store';
import { LIMITS } from '../lib/validate';

const DAILY_LIMIT = Number(process.env.ANALYZE_DAILY_LIMIT ?? '30');
const CLOUD_PHOTO_ANALYSIS = process.env.ENABLE_CLOUD_PHOTO_ANALYSIS === 'true';
const JPEG_B64_PREFIX = '/9j/'; // base64 of FF D8 FF

async function consumeQuota(owner: string, now: number): Promise<boolean> {
  const path = quotaPath(owner, new Date(now).toISOString().slice(0, 10));
  const expiresAt = now + 2 * 86400000;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const cur = await getJson<QuotaDoc>(path);
      if (!cur) {
        await putJson(path, { count: 1 } satisfies QuotaDoc, { expiresAt, ifNoneMatch: '*' });
        return true;
      }
      if (cur.value.count >= DAILY_LIMIT) return false;
      await putJson(path, { count: cur.value.count + 1 } satisfies QuotaDoc, { expiresAt, ifMatch: cur.etag });
      return true;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 409 || code === 412) continue;
      throw e;
    }
  }
  return false;
}

app.http('analyze', {
  route: 'analyze',
  methods: ['POST'],
  handler: secured(async ({ owner, req, context }) => {
    if (!CLOUD_PHOTO_ANALYSIS) return err(403, 'cloud_photo_analysis_disabled');
    const b = await readJson<{ image?: unknown }>(req);
    const image = b?.image;
    if (typeof image !== 'string' || image.length > LIMITS.analyzeImageB64 || !image.startsWith(JPEG_B64_PREFIX)) {
      return err(400, 'invalid_image');
    }
    if (!(await consumeQuota(owner, Date.now()))) return err(429, 'daily_limit_reached');
    try {
      // The image lives only in this function's memory; it is never stored or logged.
      const result = await analyzePhoto(image, (m) => context.warn(m));
      return json(200, { ...result, limit: DAILY_LIMIT });
    } catch (e) {
      const upstream = (e as { upstream?: number }).upstream;
      context.warn(`analyze failed: upstream=${upstream ?? 'n/a'}`);
      if (upstream === 429) return err(503, 'ai_busy');
      if (upstream === 400) return err(422, 'ai_rejected');
      return err(502, 'ai_failed');
    }
  }),
});

app.http('me', {
  route: 'me',
  methods: ['GET'],
  handler: secured(async ({ principal, owner }) =>
    json(200, {
      provider: principal.identityProvider,
      vaultId: owner,
      cloudPhotoAnalysis: CLOUD_PHOTO_ANALYSIS,
      name: principal.userDetails,
      analyzeDailyLimit: DAILY_LIMIT,
    }),
  ),
});

app.http('me-delete', {
  route: 'me/data',
  methods: ['DELETE'],
  handler: secured(async ({ owner }) => {
    const prefix = ownerPrefix(owner);
    // Count stays, photos and items (the units the user sees) before wiping every blob under the owner.
    let deleted = 0;
    for (const p of await listPaths(`${prefix}s/`)) {
      if (!p.endsWith('/stay.json')) continue;
      const s = await getJson<StayDoc>(p);
      if (s) deleted += 1 + s.value.photos.length + s.value.items.length;
    }
    await deletePrefix(prefix);
    return json(200, { deleted });
  }),
});
