/**
 * Finances' arithmetic (src/hive/Finances.jsx), kept apart from React so it
 * can be tested (financesModel.test.js): what a charge costs a month, the
 * next 30 days, and how the person's marks sort a scan's findings.
 */
export const CADENCE = {
  weekly: 'weekly', monthly: 'monthly', quarterly: 'every 3 months', twice_yearly: 'every 6 months', yearly: 'yearly', irregular: 'now and then',
};
const PER_MONTH = { weekly: 52 / 12, monthly: 1, quarterly: 1 / 3, twice_yearly: 1 / 6, yearly: 1 / 12, irregular: 0 };
const STEP_DAYS = { weekly: 7 };
const STEP_MONTHS = { monthly: 1, quarterly: 3, twice_yearly: 6, yearly: 12 };

/** What a charge costs a month: 0 when its amount or cadence isn't known. */
export const monthly = (r) => (r?.amount == null ? 0 : r.amount * (PER_MONTH[r.cadence] ?? 0));

/** Biggest monthly cost first; unknown amounts last, by name. */
export const byMonthly = (a, b) => monthly(b) - monthly(a) || a.merchant.localeCompare(b.merchant);

/** $15.49, or $1,204 for bigger sums. */
export function money(n, currency = 'USD') {
  const v = Number(n) || 0;
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, minimumFractionDigits: v >= 100 ? 0 : 2, maximumFractionDigits: v >= 100 ? 0 : 2 }).format(v);
  } catch {
    return `${v.toFixed(2)} ${currency}`;
  }
}

/**
 * A scan's findings, sorted by the person's marks:
 *   active      charging now (including one marked canceled that charged again since: stillCharging)
 *   stopped     canceled, ended, or marked canceled / not recurring
 *   ideas       ways to save, most money first; hiddenIdeas the ones they hid
 */
export function groupFindings(result, marks = []) {
  const byKey = new Map((marks || []).map((m) => [m.key, m]));
  const active = [], stopped = [];
  for (const r of result?.recurring || []) {
    const m = byKey.get(r.key);
    const markedOn = m ? String(m.marked_at || '').slice(0, 10) : '';
    if (m?.mark === 'canceled' && r.last_charged && r.last_charged > markedOn) active.push({ ...r, stillCharging: true });
    else if (m && (m.mark === 'canceled' || m.mark === 'not_recurring')) stopped.push({ ...r, markedAs: m.mark });
    else if (r.status === 'canceled' || r.status === 'ended') stopped.push(r);
    else active.push(r);
  }
  const ideas = [], hiddenIdeas = [];
  for (const i of result?.ideas || []) (byKey.get(i.key)?.mark === 'hidden' ? hiddenIdeas : ideas).push(i);
  ideas.sort((a, b) => (b.monthly_savings ?? -1) - (a.monthly_savings ?? -1));
  return { active, stopped, ideas, hiddenIdeas };
}

/** Adds the savings that have an estimate. */
export const sumIdeas = (ideas) => ideas.reduce((n, i) => n + (i.monthly_savings || 0), 0);

const dayOnly = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const parse = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function step(d, cadence) {
  if (STEP_DAYS[cadence]) return new Date(d.getFullYear(), d.getMonth(), d.getDate() + STEP_DAYS[cadence]);
  if (STEP_MONTHS[cadence]) return new Date(d.getFullYear(), d.getMonth() + STEP_MONTHS[cadence], d.getDate());
  return null;
}

/**
 * The next 30 days: each charge that lands in them (from its next charge, or
 * worked forward from its last one by its cadence), with its day from today,
 * plus a label for the start of each week. { charges, weeks, total }.
 */
export function runway(active, now = new Date(), days = 30) {
  const today = dayOnly(now);
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate() + days);
  const charges = [];
  for (const r of active) {
    const from = r.next_charge || r.last_charged;
    if (!from) continue;
    let d = parse(from);
    let guard = 0;
    while (d < today && guard++ < 600) { const n = step(d, r.cadence); if (!n) break; d = n; }
    while (d >= today && d < end && guard++ < 700) {
      charges.push({ key: r.key, merchant: r.merchant, amount: r.amount, currency: r.currency, date: iso(d), day: Math.round((d - today) / 86400000), trial: r.status === 'trial' });
      const n = step(d, r.cadence);
      if (!n) break;
      d = n;
    }
  }
  charges.sort((a, b) => a.day - b.day);
  const weeks = [0, 7, 14, 21, 28].map((day) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + day);
    return { day, label: day === 0 ? 'Today' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) };
  });
  return { charges, weeks, total: charges.reduce((n, c) => n + (c.amount || 0), 0) };
}
