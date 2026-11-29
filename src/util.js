// Small helpers for money, share counts and dates.
//
// Dates: the spreadsheet stores "wall clock" date-times (e.g. 2026-11-28 14:50:00
// in the family's time zone). Internally we represent them as milliseconds
// where the UTC fields equal the wall-clock fields. That keeps day boundaries
// simple and matches what you see in the sheet.

export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
export const round8 = (n) => Math.round(Number(n) * 1e8) / 1e8;

// Below this many shares a position is considered closed.
export const DUST_SHARES = 1e-7;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function nowWallClock(timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date());
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
}

// "2026-11-28 14:50:00", "2026-11-28", "11/28/2026" ... -> wall-clock ms (or NaN)
export function wallToMs(value) {
  if (value == null || value === '') return NaN;
  const s = String(value).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?)?/i);
  if (m) {
    let h = +(m[4] || 0);
    if (m[7] && /pm/i.test(m[7]) && h < 12) h += 12;
    if (m[7] && /am/i.test(m[7]) && h === 12) h = 0;
    return Date.UTC(+m[3], +m[1] - 1, +m[2], h, +(m[5] || 0), +(m[6] || 0));
  }
  const parsed = Date.parse(s + ' UTC');
  return Number.isNaN(parsed) ? Date.parse(s) : parsed;
}

// Google Sheets serial date number -> wall-clock ms
export const serialToMs = (serial) => Math.round((Number(serial) - 25569) * 86400000);

export const msToWall = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
export const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

export function parseNumber(v) {
  if (typeof v === 'number') return v;
  if (v == null) return NaN;
  const s = String(v).replace(/[$,\s]/g, '');
  if (s === '') return NaN;
  return Number(s);
}

export const SYMBOL_RE = /^[A-Z0-9^][A-Z0-9.\-=^]{0,14}$/;

export function normalizeSymbol(s) {
  const sym = String(s || '').trim().toUpperCase();
  if (!SYMBOL_RE.test(sym)) throw new HttpError(400, 'That does not look like a valid ticker symbol.');
  return sym;
}

export function money(n) {
  const v = round2(n);
  return (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function sharesStr(n) {
  return Number(n).toLocaleString('en-US', { maximumFractionDigits: 6 });
}
