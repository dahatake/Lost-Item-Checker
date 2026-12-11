export const MAX_NIGHTS = 30;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function parseDate(s: string): { y: number; m: number; d: number } | null {
  if (!DATE_RE.test(s)) return null;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return { y, m, d };
}

/** Offset (ms) of `tz` from UTC at instant `utcMs`. Positive east of UTC. */
function tzOffsetMs(utcMs: number, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** UTC epoch ms of the first instant of the given local date in `tz`. */
function localMidnightUtc(y: number, m: number, d: number, tz: string): number {
  const guess = Date.UTC(y, m - 1, d);
  const day = 86_400_000;
  const candidates = [...new Set([guess - day, guess, guess + day].map((ts) => guess - tzOffsetMs(ts, tz)))]
    .sort((a, b) => a - b);
  const local = (ts: number) => ts + tzOffsetMs(ts, tz);
  const midnight = candidates.find((ts) => local(ts) === guess);
  if (midnight !== undefined) return midnight;

  // Midnight was skipped. Find the transition, not a time on the previous day.
  let low = candidates[0];
  let high = candidates[candidates.length - 1];
  while (high - low > 1000) {
    const mid = Math.floor((low + high) / 2000) * 1000;
    if (local(mid) < guess) low = mid;
    else high = mid;
  }
  return high;
}

/** Instant at which all data of a stay must be gone: end of the check-out day in the stay's time zone. */
export function stayExpiryMs(checkOut: string, tz: string): number {
  const p = parseDate(checkOut);
  if (!p) throw new Error('invalid checkOut');
  const next = new Date(Date.UTC(p.y, p.m - 1, p.d + 1));
  return localMidnightUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), tz);
}

/** Today's local date (YYYY-MM-DD) in tz. */
export function localToday(nowMs: number, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date(nowMs),
  );
}

/**
 * Cosmos DB `ttl` is relative to the item's last write (_ts), so it must be recomputed on every write.
 * Returns whole seconds, at least 1.
 */
export function ttlSeconds(expiryMs: number, nowMs: number): number {
  return Math.max(1, Math.ceil((expiryMs - nowMs) / 1000));
}

export type StayDatesResult = { ok: true; expiresAt: number } | { ok: false; error: string };

export function validateStayDates(checkIn: string, checkOut: string, tz: string, nowMs: number): StayDatesResult {
  if (!isValidTimeZone(tz)) return { ok: false, error: 'invalid_time_zone' };
  const ci = parseDate(checkIn);
  const co = parseDate(checkOut);
  if (!ci || !co) return { ok: false, error: 'invalid_date' };
  const nights = (Date.UTC(co.y, co.m - 1, co.d) - Date.UTC(ci.y, ci.m - 1, ci.d)) / 86400000;
  if (nights < 0) return { ok: false, error: 'checkout_before_checkin' };
  if (nights > MAX_NIGHTS) return { ok: false, error: 'stay_too_long' };
  if (checkOut < localToday(nowMs, tz)) return { ok: false, error: 'checkout_in_past' };
  return { ok: true, expiresAt: stayExpiryMs(checkOut, tz) };
}
