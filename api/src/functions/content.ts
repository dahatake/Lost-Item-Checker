import { app } from '@azure/functions';
import { randomUUID } from 'node:crypto';
import { err, json, readJson, secured } from '../lib/http';
import { deleteBlob, getJson, ItemDoc, photoPath, putJson, Sealed, thumbPath } from '../lib/store';
import { isId, isProb, isSealed, LIMITS, sealed } from '../lib/validate';
import { isResponse, loadStay, updateStay } from './stays';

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
    if (stay.photos.length >= LIMITS.photosPerStay) return err(409, 'too_many_photos');
    const id = randomUUID();
    const createdAt = Date.now();
    const paths = [photoPath(owner, stay.id, id), thumbPath(owner, stay.id, id)];
    // Write ciphertext first; the photo only becomes visible once it is listed in the stay.
    await putJson(paths[0], sealed(b.blob), { expiresAt: stay.expiresAt, ifNoneMatch: '*' });
    await putJson(paths[1], sealed(b.thumb), { expiresAt: stay.expiresAt, ifNoneMatch: '*' });
    let r;
    try {
      r = await updateStay(owner, stay.id, (s) =>
        s.photos.length >= LIMITS.photosPerStay ? err(409, 'too_many_photos') : { ...s, photos: [...s.photos, { id, createdAt }] },
      );
    } catch (e) {
      await Promise.all(paths.map((p) => deleteBlob(p).catch(() => false)));
      throw e;
    }
    if (!r || isResponse(r)) {
      await Promise.all(paths.map((p) => deleteBlob(p).catch(() => false)));
      return r ?? err(404, 'not_found');
    }
    return json(201, { photo: { id, createdAt } });
  }),
});

app.http('photos-get', {
  route: 'stays/{stayId}/photos/{photoId}',
  methods: ['GET'],
  handler: secured(async ({ owner, req }) => {
    const stay = await loadStay(owner, req.params.stayId);
    const ref = stay?.photos.find((p) => p.id === req.params.photoId);
    if (!stay || !ref) return err(404, 'not_found');
    const blob = await getJson<Sealed>(photoPath(owner, stay.id, ref.id));
    if (!blob) return err(404, 'not_found');
    return json(200, { photo: { id: ref.id, blob: blob.value, createdAt: ref.createdAt } });
  }),
});

app.http('photos-delete', {
  route: 'stays/{stayId}/photos/{photoId}',
  methods: ['DELETE'],
  handler: secured(async ({ owner, req }) => {
    const photoId = req.params.photoId;
    if (!isId(photoId)) return err(404, 'not_found');
    const r = await updateStay(owner, req.params.stayId, (s) =>
      s.photos.some((p) => p.id === photoId) ? { ...s, photos: s.photos.filter((p) => p.id !== photoId) } : err(404, 'not_found'),
    );
    if (!r) return err(404, 'not_found');
    if (isResponse(r)) return r;
    await deleteBlob(photoPath(owner, r.stay.id, photoId));
    await deleteBlob(thumbPath(owner, r.stay.id, photoId));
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
    const stayId = req.params.stayId;
    if (!(await loadStay(owner, stayId))) return err(404, 'not_found');
    const b = await readJson<{ items?: NewItem[] }>(req);
    if (!b || !Array.isArray(b.items) || b.items.length === 0 || b.items.length > 30) return err(400, 'invalid_items');
    const input = b.items;
    let created: ItemDoc[] = [];
    const r = await updateStay(owner, stayId, (stay) => {
      if (stay.items.length + input.length > LIMITS.itemsPerStay) return err(409, 'too_many_items');
      const photoIds = new Set(stay.photos.map((p) => p.id));
      const now = Date.now();
      const docs: ItemDoc[] = [];
      for (const it of input) {
        if (!isSealed(it.label, LIMITS.labelB64)) return err(400, 'invalid_label');
        if (it.photoId != null && !(typeof it.photoId === 'string' && photoIds.has(it.photoId))) return err(400, 'invalid_photo_ref');
        if (!isProb(it.belongingProb) || !isProb(it.valuableProb)) return err(400, 'invalid_prob');
        docs.push({
          id: randomUUID(),
          photoId: (it.photoId as string) ?? null,
          label: sealed(it.label),
          source: it.source === 'ai' ? 'ai' : 'manual',
          belongingProb: (it.belongingProb as number) ?? null,
          valuableProb: (it.valuableProb as number) ?? null,
          checked: false,
          checkedAt: null,
          createdAt: now + docs.length,
        });
      }
      created = docs;
      return { ...stay, items: [...stay.items, ...docs] };
    });
    if (!r) return err(404, 'not_found');
    if (isResponse(r)) return r;
    return json(201, { items: created.map((d) => ({ id: d.id, createdAt: d.createdAt })) });
  }),
});

app.http('items-update', {
  route: 'stays/{stayId}/items/{itemId}',
  methods: ['PATCH'],
  handler: secured(async ({ owner, req }) => {
    const itemId = req.params.itemId;
    if (!isId(itemId) || !(await loadStay(owner, req.params.stayId))) return err(404, 'not_found');
    const b = await readJson(req);
    if (!b) return err(400, 'invalid_json');
    const setChecked = typeof b.checked === 'boolean';
    const setLabel = b.label !== undefined;
    if (setLabel && !isSealed(b.label, LIMITS.labelB64)) return err(400, 'invalid_label');
    if (!setChecked && !setLabel) return err(400, 'nothing_to_update');
    const label = setLabel ? sealed(b.label as Sealed) : null;
    const now = Date.now();
    const r = await updateStay(owner, req.params.stayId, (stay) => {
      if (!stay.items.some((i) => i.id === itemId)) return err(404, 'not_found');
      const items = stay.items.map((i) => {
        if (i.id !== itemId) return i;
        const next = { ...i };
        if (setChecked) {
          next.checked = b.checked as boolean;
          next.checkedAt = b.checked ? now : null;
        }
        if (label) next.label = label;
        return next;
      });
      return { ...stay, items };
    });
    if (!r) return err(404, 'not_found');
    if (isResponse(r)) return r;
    return json(200, { ok: true, checkedAt: setChecked && b.checked ? now : null });
  }),
});

app.http('items-delete', {
  route: 'stays/{stayId}/items/{itemId}',
  methods: ['DELETE'],
  handler: secured(async ({ owner, req }) => {
    const itemId = req.params.itemId;
    if (!isId(itemId)) return err(404, 'not_found');
    const r = await updateStay(owner, req.params.stayId, (stay) =>
      stay.items.some((i) => i.id === itemId) ? { ...stay, items: stay.items.filter((i) => i.id !== itemId) } : err(404, 'not_found'),
    );
    if (!r) return err(404, 'not_found');
    if (isResponse(r)) return r;
    return json(200, { deleted: 1 });
  }),
});
