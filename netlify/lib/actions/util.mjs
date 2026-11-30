/* Small checks the chatbot's tools share. */

/** A trimmed string of at most `n` characters ('' for anything else). */
export const clip = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

/** An array however it arrived: a list, one string, or nothing. */
export const listOf = (v) => (Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? [v] : []);

const validDate = (s) => {
  const d = new Date(`${s}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

export const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && validDate(v);
export const isTime = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
export const isLocalDateTime = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v) && isDate(v.slice(0, 10)) && isTime(v.slice(11));

/** An IANA zone like Europe/Lisbon (or UTC). Abbreviations such as CST are refused: they aren't one place. */
export function isTimeZone(v) {
  if (typeof v !== 'string' || v.length > 64 || !(v === 'UTC' || /^[A-Za-z_]+\/[A-Za-z0-9_+\-/]+$/.test(v))) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: v });
    return true;
  } catch {
    return false;
  }
}

/** Today's date (YYYY-MM-DD) in a time zone. */
export function todayIn(tz = 'America/Chicago', now = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
