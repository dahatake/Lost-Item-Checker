import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type ItemDto, type StayDto } from './api';
import { deleteKey, loadKey, open, openJson } from './crypto';
import { jpegUrl } from './image';
import type { Label } from './logic';

export function useHashRoute(): string[] {
  const parse = () => location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const [parts, setParts] = useState(parse);
  useEffect(() => {
    const h = () => setParts(parse());
    window.addEventListener('hashchange', h);
    return () => window.removeEventListener('hashchange', h);
  }, []);
  return parts;
}

export const go = (path: string) => {
  location.hash = path;
};

export type Item = ItemDto & { text: Label };
export interface PhotoView {
  id: string;
  thumbUrl: string;
  createdAt: number;
}
export interface StayData {
  stay: StayDto;
  key: CryptoKey | null;
  title: string;
  photos: PhotoView[];
  items: Item[];
}

/** Loads a stay and decrypts it with the key held on this device. */
export function useStay(stayId: string) {
  const [data, setData] = useState<StayData | null>(null);
  const [error, setError] = useState<unknown>(null);
  const urls = useRef<string[]>([]);
  const fullCache = useRef(new Map<string, Promise<string>>());
  const locked = useRef(false);

  const clearPhotos = useCallback(() => {
    urls.current.forEach((url) => URL.revokeObjectURL(url));
    urls.current = [];
    fullCache.current.forEach((p) => p.then((url) => URL.revokeObjectURL(url), () => undefined));
    fullCache.current.clear();
  }, []);

  const lock = useCallback(() => {
    locked.current = true;
    clearPhotos();
    setData((current) => current && {
      ...current, key: null, title: '（この端末では復号できません）', photos: [], items: [],
    });
  }, [clearPhotos]);

  useEffect(() => {
    if (!data) return;
    const expire = () => {
      if (Date.now() >= data.stay.expiresAt) {
        lock();
        setData(null);
        void deleteKey(stayId).then(() => location.replace('/')).catch(setError);
      }
    };
    const timer = window.setInterval(expire, 1000);
    document.addEventListener('visibilitychange', expire);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', expire);
    };
  }, [data?.stay.expiresAt, lock, stayId]);

  const reload = useCallback(async () => {
    try {
      const [res, key] = await Promise.all([api.stay(stayId), loadKey(stayId)]);
      let title = '（この端末では復号できません）';
      const photos: PhotoView[] = [];
      const items: Item[] = [];
      if (key && !locked.current) {
        title = await openJson<string>(key, 'title', res.stay.title);
        for (const p of res.photos) {
          const bytes = await open(key, 'thumb', p.thumb);
          if (locked.current) return;
          const u = jpegUrl(bytes);
          urls.current.push(u);
          photos.push({ id: p.id, thumbUrl: u, createdAt: p.createdAt });
        }
        if (locked.current) return;
        for (const it of res.items) items.push({ ...it, text: await openJson<Label>(key, 'label', it.label) });
      }
      setData({ stay: res.stay, key, title, photos, items });
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [stayId]);

  useEffect(() => {
    void reload();
    return clearPhotos;
  }, [clearPhotos, reload]);

  const fullPhoto = useCallback(
    (photoId: string): Promise<string> => {
      const cached = fullCache.current.get(photoId);
      if (cached) return cached;
      const p = (async () => {
        const key = data?.key;
        if (!key || locked.current) throw new Error('no_key');
        const { photo } = await api.photo(stayId, photoId);
        const bytes = await open(key, 'photo', photo.blob);
        if (locked.current) throw new Error('no_key');
        return jpegUrl(bytes);
      })();
      p.catch(() => fullCache.current.delete(photoId));
      fullCache.current.set(photoId, p);
      return p;
    },
    [data?.key, stayId],
  );

  return { data, setData, error, reload, fullPhoto, lock };
}
