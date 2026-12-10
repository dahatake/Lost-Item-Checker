import { app } from '@azure/functions';
import { analyzePhoto } from '../lib/ai';
import { err, json, readJson, secured } from '../lib/http';
import { data, QuotaDoc } from '../lib/store';
import { LIMITS } from '../lib/validate';

const DAILY_LIMIT = Number(process.env.ANALYZE_DAILY_LIMIT ?? '30');
const CLOUD_PHOTO_ANALYSIS = process.env.ENABLE_CLOUD_PHOTO_ANALYSIS === 'true';
const JPEG_B64_PREFIX = '/9j/'; // base64 of FF D8 FF

async function consumeQuota(owner: string, now: number): Promise<boolean> {
  const day = new Date(now).toISOString().slice(0, 10);
  const id = `quota-${day}`;
  const c = data();
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const { resource, etag } = await c.item(id, owner).read<QuotaDoc>();
      if (!resource) {
        const doc: QuotaDoc = { id, userId: owner, type: 'quota', count: 1, expiresAt: now + 2 * 86400000, ttl: 2 * 86400 };
        await c.items.create(doc);
        return true;
      }
      if (resource.count >= DAILY_LIMIT) return false;
      await c.item(id, owner).replace({ ...resource, count: resource.count + 1 }, { accessCondition: { type: 'IfMatch', condition: etag! } });
      return true;
    } catch (e) {
      const code = (e as { code?: number }).code;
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
    const { resources } = await data()
      .items.query<{ id: string }>({ query: 'SELECT c.id FROM c' }, { partitionKey: owner })
      .fetchAll();
    for (const d of resources) {
      await data().item(d.id, owner).delete().catch((e) => {
        if (e.code !== 404) throw e;
      });
    }
    return json(200, { deleted: resources.length });
  }),
});
