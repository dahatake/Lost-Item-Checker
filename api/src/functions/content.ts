import { app } from '@azure/functions';
import { randomUUID } from 'node:crypto';
import { err, json, readJson, secured } from '../lib/http';
import { data, ItemDoc, PhotoDoc } from '../lib/store';
import { ttlSeconds } from '../lib/ttl';
import { isId, isProb, isSealed, LIMITS, sealed } from '../lib/validate';
import { listChildren, loadStay } from './stays';

app.http('photos-create', {
  route: 'stays/{stayId}/photos',
  methods: ['POST'],
  handler: secured(async ({ owner, req }) => {
    const stay = await loadStay(owner, req.params.stayId);
    if (!stay) return err(404, 'not_found');
    const b = await readJson(req);
    if (!b) return err(400, 'invalid_json');
    if (!isSealed(b.blob, LIMITS.photoB64)) return err(400, 'invalid_photo');
    if (!isSealed(b.thumb, LIMITS.thumbB64)) return err(400, 'invalid_thumb');
    const children = await listChildren(owner, stay.id);
    if (children.filter((c) => c.type === 'photo').length >= LIMITS.photosPerStay) return err(409, 'too_many_photos');
    const now = Date.now();
    const doc: PhotoDoc = {
      id: randomUUID(),
      userId: owner,
      type: 'photo',
      stayId: stay.id,
      blob: sealed(b.blob),
      thumb: sealed(b.thumb),
      createdAt: now,
      expiresAt: stay.expiresAt,
      ttl: ttlSeconds(stay.expiresAt, now),
    };
    await data().items.create(doc);
    return json(201, { photo: { id: doc.id, createdAt: doc.createdAt } });
  }),
});

app.http('photos-get', {
  route: 'stays/{stayId}/photos/{photoId}',
  methods: ['GET'],
  handler: secured(async ({ owner, req }) => {
    const stay = await loadStay(owner, req.params.stayId);
    if (!stay || !isId(req.params.photoId)) return err(404, 'not_found');
    const { resource } = await data().item(req.params.photoId, owner).read<PhotoDoc>();
    if (!resource || resource.type !== 'photo' || resource.stayId !== stay.id) return err(404, 'not_found');
    return json(200, { photo: { id: resource.id, blob: resource.blob, createdAt: resource.createdAt } });
  }),
});

app.http('photos-delete', {
  route: 'stays/{stayId}/photos/{photoId}',
  methods: ['DELETE'],
  handler: secured(async ({ owner, req }) => {
    const stay = await loadStay(owner, req.params.stayId);
    if (!stay || !isId(req.params.photoId)) return err(404, 'not_found');
    const { resource } = await data().item(req.params.photoId, owner).read<PhotoDoc>();
    if (!resource || resource.type !== 'photo' || resource.stayId !== stay.id) return err(404, 'not_found');
    await data().item(resource.id, owner).delete();
    return json(200, { deleted: 1 });
  }),
});

interface NewItem {
  label: unknown;
  photoId?: unknown;
  source?: unknown;
  belongingProb?: unknown;
  valuableProb?: unknown;
}

app.http('items-create', {
  route: 'stays/{stayId}/items',
  methods: ['POST'],
  handler: secured(async ({ owner, req }) => {
    const stay = await loadStay(owner, req.params.stayId);
    if (!stay) return err(404, 'not_found');
    const b = await readJson<{ items?: NewItem[] }>(req);
    if (!b || !Array.isArray(b.items) || b.items.length === 0 || b.items.length > 30) return err(400, 'invalid_items');
    const children = await listChildren(owner, stay.id);
    if (children.filter((c) => c.type === 'item').length + b.items.length > LIMITS.itemsPerStay) {
      return err(409, 'too_many_items');
    }
    const photoIds = new Set(children.filter((c) => c.type === 'photo').map((c) => c.id));
    const now = Date.now();
    const docs: ItemDoc[] = [];
    for (const it of b.items) {
      if (!isSealed(it.label, LIMITS.labelB64)) return err(400, 'invalid_label');
      if (it.photoId != null && !(typeof it.photoId === 'string' && photoIds.has(it.photoId))) return err(400, 'invalid_photo_ref');
      if (!isProb(it.belongingProb) || !isProb(it.valuableProb)) return err(400, 'invalid_prob');
      docs.push({
        id: randomUUID(),
        userId: owner,
        type: 'item',
        stayId: stay.id,
        photoId: (it.photoId as string) ?? null,
        label: sealed(it.label),
        source: it.source === 'ai' ? 'ai' : 'manual',
        belongingProb: (it.belongingProb as number) ?? null,
        valuableProb: (it.valuableProb as number) ?? null,
        checked: false,
        checkedAt: null,
        createdAt: now + docs.length,
        expiresAt: stay.expiresAt,
        ttl: ttlSeconds(stay.expiresAt, now),
      });
    }
    for (const d of docs) await data().items.create(d);
    return json(201, { items: docs.map((d) => ({ id: d.id, createdAt: d.createdAt })) });
  }),
});

app.http('items-update', {
  route: 'stays/{stayId}/items/{itemId}',
  methods: ['PATCH'],
  handler: secured(async ({ owner, req }) => {
    const stay = await loadStay(owner, req.params.stayId);
    if (!stay || !isId(req.params.itemId)) return err(404, 'not_found');
    const b = await readJson(req);
    if (!b) return err(400, 'invalid_json');
    const { resource } = await data().item(req.params.itemId, owner).read<ItemDoc>();
    if (!resource || resource.type !== 'item' || resource.stayId !== stay.id) return err(404, 'not_found');
    const now = Date.now();
    const ops: { op: 'set'; path: string; value: unknown }[] = [
      // ttl is relative to the last write, so every write must refresh it.
      { op: 'set', path: '/ttl', value: ttlSeconds(stay.expiresAt, now) },
    ];
    if (typeof b.checked === 'boolean') {
      ops.push({ op: 'set', path: '/checked', value: b.checked });
      ops.push({ op: 'set', path: '/checkedAt', value: b.checked ? now : null });
    }
    if (b.label !== undefined) {
      if (!isSealed(b.label, LIMITS.labelB64)) return err(400, 'invalid_label');
      ops.push({ op: 'set', path: '/label', value: sealed(b.label) });
    }
    if (ops.length === 1) return err(400, 'nothing_to_update');
    await data().item(resource.id, owner).patch(ops);
    return json(200, { ok: true, checkedAt: typeof b.checked === 'boolean' && b.checked ? now : null });
  }),
});

app.http('items-delete', {
  route: 'stays/{stayId}/items/{itemId}',
  methods: ['DELETE'],
  handler: secured(async ({ owner, req }) => {
    const stay = await loadStay(owner, req.params.stayId);
    if (!stay || !isId(req.params.itemId)) return err(404, 'not_found');
    const { resource } = await data().item(req.params.itemId, owner).read<ItemDoc>();
    if (!resource || resource.type !== 'item' || resource.stayId !== stay.id) return err(404, 'not_found');
    await data().item(resource.id, owner).delete();
    return json(200, { deleted: 1 });
  }),
});
