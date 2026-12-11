import { app, HttpResponseInit } from '@azure/functions';
import { randomUUID } from 'node:crypto';
import { err, json, readJson, secured } from '../lib/http';
import {
  data,
  deletePrefix,
  getJson,
  ItemDoc,
  ownerPrefix,
  photoPath,
  putJson,
  Sealed,
  StayDoc,
  stayPath,
  stayPrefix,
  thumbPath,
  update,
} from '../lib/store';
import { EXPIRES_META } from '../lib/retention';
import { validateStayDates } from '../lib/ttl';
import { isId, isSealed, LIMITS, sealed } from '../lib/validate';

export async function loadStay(owner: string, stayId: string, now = Date.now()): Promise<StayDoc | null> {
  if (!isId(stayId)) return null;
  const r = await getJson<StayDoc>(stayPath(owner, stayId));
  // The hourly purge may lag; never serve anything past its expiry.
  if (!r || r.value.expiresAt <= now) return null;
  return r.value;
}

/** Read-modify-write on a live stay. Returns null when the stay is missing or expired. */
export function updateStay(
  owner: string,
  stayId: string,
  mutate: (s: StayDoc) => StayDoc | HttpResponseInit,
): Promise<{ stay: StayDoc } | HttpResponseInit | null> {
  return update<StayDoc, { stay: StayDoc } | HttpResponseInit | null>(stayPath(owner, stayId), (cur) => {
    if (cur.expiresAt <= Date.now()) return { abort: null };
    const next = mutate(cur);
    if (!('id' in next)) return { abort: next };
    return { value: next, expiresAt: next.expiresAt, result: { stay: next } };
  }).then((r) => r ?? null);
}

export const isResponse = (r: unknown): r is HttpResponseInit => !!r && typeof r === 'object' && 'status' in r;

const publicStay = (s: StayDoc) => ({
  id: s.id,
  checkIn: s.checkIn,
  checkOut: s.checkOut,
  timeZone: s.timeZone,
  title: s.title,
  expiresAt: s.expiresAt,
  createdAt: s.createdAt,
});

const publicItem = (i: ItemDoc) => ({
  id: i.id,
  photoId: i.photoId,
  label: i.label,
  source: i.source,
  belongingProb: i.belongingProb,
  valuableProb: i.valuableProb,
  checked: i.checked,
  checkedAt: i.checkedAt,
  createdAt: i.createdAt,
});

app.http('stays-list', {
  route: 'stays',
  methods: ['GET'],
  handler: secured(async ({ owner }) => {
    const now = Date.now();
    const ids: string[] = [];
    for await (const b of data().listBlobsFlat({ prefix: `${ownerPrefix(owner)}s/`, includeMetadata: true })) {
      const m = /\/s\/([^/]+)\/stay\.json$/.exec(b.name);
      const exp = Number(b.metadata?.[EXPIRES_META] ?? 0);
      if (m && exp > now) ids.push(m[1]);
    }
    const loaded = await Promise.all(ids.map((id) => loadStay(owner, id, now)));
    const stays = loaded.filter((s): s is StayDoc => !!s).sort((a, b) => a.checkIn.localeCompare(b.checkIn));
    return json(200, { stays: stays.map(publicStay) });
  }),
});

app.http('stays-create', {
  route: 'stays',
  methods: ['POST'],
  handler: secured(async ({ owner, req }) => {
    const b = await readJson(req);
    if (!b) return err(400, 'invalid_json');
    const { checkIn, checkOut, timeZone, title } = b as Record<string, string>;
    if (typeof checkIn !== 'string' || typeof checkOut !== 'string' || typeof timeZone !== 'string') {
      return err(400, 'invalid_dates');
    }
    if (!isSealed(title, LIMITS.titleB64)) return err(400, 'invalid_title');
    const now = Date.now();
    const v = validateStayDates(checkIn, checkOut, timeZone, now);
    if (!v.ok) return err(400, v.error);
    const doc: StayDoc = {
      id: randomUUID(),
      checkIn,
      checkOut,
      timeZone,
      title: sealed(title),
      createdAt: now,
      expiresAt: v.expiresAt,
      photos: [],
      items: [],
    };
    await putJson(stayPath(owner, doc.id), doc, { expiresAt: doc.expiresAt, ifNoneMatch: '*' });
    return json(201, { stay: publicStay(doc) });
  }),
});

app.http('stays-get', {
  route: 'stays/{stayId}',
  methods: ['GET'],
  handler: secured(async ({ owner, req }) => {
    const stay = await loadStay(owner, req.params.stayId);
    if (!stay) return err(404, 'not_found');
    const refs = [...stay.photos].sort((a, b) => a.createdAt - b.createdAt);
    const thumbs = await Promise.all(refs.map((p) => getJson<Sealed>(thumbPath(owner, stay.id, p.id))));
    const photos = refs.flatMap((p, i) => (thumbs[i] ? [{ id: p.id, thumb: thumbs[i]!.value, createdAt: p.createdAt }] : []));
    const items = [...stay.items].sort((a, b) => a.createdAt - b.createdAt).map(publicItem);
    return json(200, { stay: publicStay(stay), photos, items });
  }),
});

app.http('stays-update', {
  route: 'stays/{stayId}',
  methods: ['PATCH'],
  handler: secured(async ({ owner, req }) => {
    const stayId = req.params.stayId;
    if (!(await loadStay(owner, stayId))) return err(404, 'not_found');
    const b = await readJson(req);
    if (!b) return err(400, 'invalid_json');
    if (b.title !== undefined && !isSealed(b.title, LIMITS.titleB64)) return err(400, 'invalid_title');
    const r = await updateStay(owner, stayId, (stay) => {
      const checkIn = typeof b.checkIn === 'string' ? b.checkIn : stay.checkIn;
      const checkOut = typeof b.checkOut === 'string' ? b.checkOut : stay.checkOut;
      const timeZone = typeof b.timeZone === 'string' ? b.timeZone : stay.timeZone;
      const v = validateStayDates(checkIn, checkOut, timeZone, Date.now());
      if (!v.ok) return err(400, v.error);
      return {
        ...stay,
        checkIn,
        checkOut,
        timeZone,
        title: b.title ? sealed(b.title as never) : stay.title,
        expiresAt: v.expiresAt,
      };
    });
    if (!r) return err(404, 'not_found');
    if (isResponse(r)) return r;
    // Photo blobs carry their own expiry metadata for the purge; keep them in step with the stay.
    for (const p of r.stay.photos) {
      for (const path of [photoPath(owner, stayId, p.id), thumbPath(owner, stayId, p.id)]) {
        await data()
          .getBlockBlobClient(path)
          .setMetadata({ [EXPIRES_META]: String(r.stay.expiresAt) })
          .catch((e) => {
            if (e.statusCode !== 404) throw e;
          });
      }
    }
    return json(200, { stay: publicStay(r.stay) });
  }),
});

/** Deletes the stay and everything under it. Returns stays + photos + items removed. */
export async function deleteStayCascade(owner: string, stayId: string): Promise<number> {
  const cur = await getJson<StayDoc>(stayPath(owner, stayId));
  const count = cur ? 1 + cur.value.photos.length + cur.value.items.length : 0;
  const removed = await deletePrefix(stayPrefix(owner, stayId));
  return cur ? count : removed;
}

app.http('stays-delete', {
  route: 'stays/{stayId}',
  methods: ['DELETE'],
  handler: secured(async ({ owner, req }) => {
    if (!isId(req.params.stayId)) return err(404, 'not_found');
    const deleted = await deleteStayCascade(owner, req.params.stayId);
    return json(200, { deleted });
  }),
});
