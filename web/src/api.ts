import type { Sealed } from './crypto';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/${path}`, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    let code = `http_${res.status}`;
    try {
      code = ((await res.json()) as { error?: string }).error ?? code;
    } catch {
      /* non-JSON error page */
    }
    throw new ApiError(res.status, code);
  }
  return (await res.json()) as T;
}

export interface Me {
  provider: string;
  vaultId: string;
  cloudPhotoAnalysis: boolean;
  name: string;
  analyzeDailyLimit: number;
}
export interface StayDto {
  id: string;
  checkIn: string;
  checkOut: string;
  timeZone: string;
  title: Sealed;
  expiresAt: number;
  createdAt: number;
}
export interface PhotoDto {
  id: string;
  thumb: Sealed;
  createdAt: number;
}
export interface ItemDto {
  id: string;
  photoId: string | null;
  label: Sealed;
  source: 'ai' | 'manual';
  belongingProb: number | null;
  valuableProb: number | null;
  checked: boolean;
  checkedAt: number | null;
  createdAt: number;
}
export type Bucket = 'suggested' | 'review' | 'fixture';
export interface Candidate {
  name: string;
  nameEn: string;
  where: string;
  category: string;
  belongingProb: number | null;
  hotelProb: number | null;
  valuableProb: number | null;
  bucket: Bucket;
}
export interface NewItem {
  label: Sealed;
  photoId?: string | null;
  source: 'ai' | 'manual';
  belongingProb?: number | null;
  valuableProb?: number | null;
}

export const api = {
  me: () => call<Me>('GET', 'me'),
  deleteAll: () => call<{ deleted: number }>('DELETE', 'me/data'),
  stays: () => call<{ stays: StayDto[] }>('GET', 'stays'),
  createStay: (b: { checkIn: string; checkOut: string; timeZone: string; title: Sealed }) =>
    call<{ stay: StayDto }>('POST', 'stays', b),
  stay: (id: string) => call<{ stay: StayDto; photos: PhotoDto[]; items: ItemDto[] }>('GET', `stays/${id}`),
  updateStay: (id: string, b: { checkIn?: string; checkOut?: string; timeZone?: string; title?: Sealed }) =>
    call<{ stay: StayDto }>('PATCH', `stays/${id}`, b),
  deleteStay: (id: string) => call<{ deleted: number }>('DELETE', `stays/${id}`),
  addPhoto: (id: string, b: { blob: Sealed; thumb: Sealed }) =>
    call<{ photo: { id: string; createdAt: number } }>('POST', `stays/${id}/photos`, b),
  photo: (id: string, photoId: string) =>
    call<{ photo: { id: string; blob: Sealed; createdAt: number } }>('GET', `stays/${id}/photos/${photoId}`),
  deletePhoto: (id: string, photoId: string) => call<{ deleted: number }>('DELETE', `stays/${id}/photos/${photoId}`),
  addItems: (id: string, items: NewItem[]) =>
    call<{ items: { id: string; createdAt: number }[] }>('POST', `stays/${id}/items`, { items }),
  updateItem: (id: string, itemId: string, b: { checked?: boolean; label?: Sealed }) =>
    call<{ ok: true; checkedAt: number | null }>('PATCH', `stays/${id}/items/${itemId}`, b),
  deleteItem: (id: string, itemId: string) => call<{ deleted: number }>('DELETE', `stays/${id}/items/${itemId}`),
  analyze: (imageB64: string) =>
    call<{ items: Candidate[]; decision: boolean; limit: number }>('POST', 'analyze', { image: imageB64 }),
};

export const ERROR_TEXT: Record<string, string> = {
  not_signed_in: 'ログインが必要です。',
  cloud_photo_analysis_disabled: '写真のプライバシー保護のため、クラウドAI解析は無効です。',
  aad_domain_not_allowed: 'Microsoft アカウントは @microsoft.com のみ利用できます。',
  provider_not_allowed: 'このログイン方法は許可されていません。',
  not_found: '見つかりませんでした（期限切れで削除された可能性があります）。',
  checkout_before_checkin: 'チェックアウト日はチェックイン日以降にしてください。',
  checkout_in_past: 'チェックアウト日が過去の日付です。',
  stay_too_long: '滞在は最大30泊までです。',
  invalid_date: '日付が正しくありません。',
  invalid_time_zone: 'タイムゾーンが正しくありません。',
  too_many_photos: '1つの滞在に保存できる写真は40枚までです。',
  too_many_items: '1つの滞在に保存できる項目は300件までです。',
  daily_limit_reached: '本日のAI解析の上限に達しました。手動で追加してください。',
  ai_busy: 'AIが混み合っています。少し待ってから再度お試しください。',
  ai_rejected: 'この写真はAIで解析できませんでした。手動で追加してください。',
  ai_failed: 'AI解析に失敗しました。手動で追加してください。',
  invalid_image: '画像の形式が正しくありません。',
  internal_error: 'サーバーでエラーが発生しました。',
};

export function errorText(e: unknown): string {
  if (e instanceof ApiError) return ERROR_TEXT[e.code] ?? `エラーが発生しました（${e.code}）`;
  if (e instanceof Error && e.name === 'OperationError') return 'この端末の鍵で復号できませんでした。';
  return e instanceof Error ? e.message : String(e);
}
