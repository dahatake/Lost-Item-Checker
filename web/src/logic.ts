// Pure helpers (unit tested).

export interface Label {
  name: string;
  where?: string;
}

export function todayIn(timeZone: string, now = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function nights(checkIn: string, checkOut: string): number {
  return Math.round((Date.parse(`${checkOut}T00:00:00Z`) - Date.parse(`${checkIn}T00:00:00Z`)) / 86_400_000);
}

export function remainingText(expiresAt: number, now = Date.now()): string {
  const ms = expiresAt - now;
  if (ms <= 0) return '削除済み';
  const h = Math.floor(ms / 3_600_000);
  if (h >= 48) return `あと${Math.floor(h / 24)}日で自動削除`;
  if (h >= 1) return `あと${h}時間で自動削除`;
  return `あと${Math.max(1, Math.floor(ms / 60_000))}分で自動削除`;
}

export function formatYmd(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const wd = '日月火水木金土'[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${m}/${d}(${wd})`;
}

/** Departure check order: unchecked first, then likely valuables, then by photo / creation order. */
export function checkOrder<T extends { checked: boolean; valuableProb: number | null; createdAt: number }>(items: T[]): T[] {
  return [...items].sort(
    (a, b) =>
      Number(a.checked) - Number(b.checked) ||
      (b.valuableProb ?? 0) - (a.valuableProb ?? 0) ||
      a.createdAt - b.createdAt,
  );
}

export function isValuable(p: number | null | undefined): boolean {
  return typeof p === 'number' && p >= 0.5;
}

export function cleanLabel(l: Label): Label | null {
  const name = l.name.trim().slice(0, 60);
  if (!name) return null;
  const where = l.where?.trim().slice(0, 60);
  return where ? { name, where } : { name };
}
