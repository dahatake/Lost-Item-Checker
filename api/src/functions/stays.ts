import { app } from '@azure/functions';
import { randomUUID } from 'node:crypto';
import { err, json, readJson, secured } from '../lib/http';
import { data, ItemDoc, PhotoDoc, StayDoc } from '../lib/store';
import { ttlSeconds, validateStayDates } from '../lib/ttl';
import { isId, isSealed, LIMITS, sealed } from '../lib/validate';

type ChildDoc = PhotoDoc | ItemDoc;

export async function loadStay(owner: string, stayId: string, now = Date.now()): Promise<StayDoc | null> {
  if (!isId(stayId)) return null;
  try {
    const { resource } = await data().item(stayId, owner).read<StayDoc>();
    // Cosmos hides expired items, but double-check in case TTL deletion lags.
    if (!resource || resource.type !== 'stay' || resource.expiresAt <= now) return null;
    return resource;
  } catch (e) {
    if ((e as { code?: number }).code === 404) return null;
    throw e;
  }
}

export async function listChildren(owner: string, stayId: string): Promise<ChildDoc[]> {
  const { resources } = await data()
    .items.query<ChildDoc>(
      {
        query: 'SELECT * FROM c WHERE c.stayId = @s AND (c.type = "item" OR c.type = "photo")',
        parameters: [{ name: '@s', value: stayId }],
      },
      { partitionKey: owner },
    )
    .fetchAll();
  return resources;
}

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
    const { resources } = await data()
      .items.query<StayDoc>({ query: 'SELECT * FROM c WHERE c.type = "stay"' }, { partitionKey: owner })
      .fetchAll();
    const stays = resources.filter((s) => s.expiresAt > now).sort((a, b) => a.checkIn.localeCompare(b.checkIn));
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
      userId: owner,
      type: 'stay',
      checkIn,
      checkOut,
      timeZone,
      title: sealed(title),
      createdAt: now,
      expiresAt: v.expiresAt,
      ttl: ttlSeconds(v.expiresAt, now),
    };
    await data().items.create(doc);
    return json(201, { stay: publicStay(doc) });
  }),
});

app.http('stays-get', {
  route: 'stays/{stayId}',
  methods: ['GET'],
  handler: secured(async ({ owner, req }) => {
    const stay = await loadStay(owner, req.params.stayId);
    if (!stay) return err(404, 'not_found');
    const children = await listChildren(owner, stay.id);
    const photos = children
      .filter((c): c is PhotoDoc => c.type === 'photo')
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((p) => ({ id: p.id, thumb: p.thumb, createdAt: p.createdAt }));
    const items = children
      .filter((c): c is ItemDoc => c.type === 'item')
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(publicItem);
    return json(200, { stay: publicStay(stay), photos, items });
  }),
});

app.http('stays-update', {
  route: 'stays/{stayId}',
  methods: ['PATCH'],
  handler: secured(async ({ owner, req }) => {
    const stay = await loadStay(owner, req.params.stayId);
    if (!stay) return err(404, 'not_found');
    const b = await readJson(req);
    if (!b) return err(400, 'invalid_json');
    const checkIn = typeof b.checkIn === 'string' ? b.checkIn : stay.checkIn;
    const checkOut = typeof b.checkOut === 'string' ? b.checkOut : stay.checkOut;
    const timeZone = typeof b.timeZone === 'string' ? b.timeZone : stay.timeZone;
    if (b.title !== undefined && !isSealed(b.title, LIMITS.titleB64)) return err(400, 'invalid_title');
    const now = Date.now();
    const v = validateStayDates(checkIn, checkOut, timeZone, now);
    if (!v.ok) return err(400, v.error);
    const updated: StayDoc = {
      ...stay,
      checkIn,
      checkOut,
      timeZone,
      title: b.title ? sealed(b.title as never) : stay.title,
      expiresAt: v.expiresAt,
      ttl: ttlSeconds(v.expiresAt, now),
    };
    await data().item(stay.id, owner).replace(updated);
    if (updated.expiresAt !== stay.expiresAt) {
      // Every child carries its own expiry; move them together with the stay.
      const children = await listChildren(owner, stay.id);
      for (const c of children) {
        await data().item(c.id, owner).patch([
          { op: 'set', path: '/expiresAt', value: updated.expiresAt },
          { op: 'set', path: '/ttl', value: ttlSeconds(updated.expiresAt, Date.now()) },
        ]);
      }
    }
    return json(200, { stay: publicStay(updated) });
  }),
});

export async function deleteStayCascade(owner: string, stayId: string): Promise<number> {
  const children = await listChildren(owner, stayId);
  let n = 0;
  for (const c of children) {
    await data().item(c.id, owner).delete().catch((e) => {
      if (e.code !== 404) throw e;
    });
    n++;
  }
  await data().item(stayId, owner).delete().catch((e) => {
    if (e.code !== 404) throw e;
  });
  return n + 1;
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
