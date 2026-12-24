// due-soon.js — which card payments and bills fall due in the next few days (Money > Month view).
// Pure functions; `today` is an Eastern calendar date { y, m, d } (m is 1-12).

export function easternToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now).split('-').map(Number);
  return { y: parts[0], m: parts[1], d: parts[2] };
}

const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

// Days from today until the next occurrence of dueDay (0 = today). The day is clamped to the
// month's length (31 in a 30-day month = the 30th); a day already past rolls into next month.
export function daysUntilDue(dueDay, today) {
  const n = Math.floor(Number(dueDay));
  if (!(n >= 1 && n <= 31)) return null;
  const at = (y, m) => Date.UTC(y, m - 1, Math.min(n, daysInMonth(y, m)));
  const base = Date.UTC(today.y, today.m - 1, today.d);
  let t = at(today.y, today.m);
  if (t < base) t = today.m === 12 ? at(today.y + 1, 1) : at(today.y, today.m + 1);
  return Math.round((t - base) / 86400000);
}

// items: [{ name, dueDay, cents }] -> those due within `within` days, soonest first.
export function dueSoon(items, today, within = 7) {
  return (items || [])
    .map((i) => ({ ...i, days: daysUntilDue(i.dueDay, today) }))
    .filter((i) => i.days != null && i.days <= within)
    .sort((a, b) => a.days - b.days || String(a.name).localeCompare(String(b.name)));
}

export const daysLabel = (n) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`);
