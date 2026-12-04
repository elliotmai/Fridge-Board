/*
 * Claude's workshop (Hive's Workshop tool and the TV panel): the rules for
 * ordering and counting ideas, apart from React so they can be tested
 * (workshopModel.test.js). An idea is a brain.workshop row:
 * { id, key, title, pitch, status, link, by_whom, reaction, updated_at, ... }.
 */

/** Where an idea stands, in the order the tool shows them. */
export const STATUSES = ['prototyping', 'brainstorming', 'parked', 'shipped'];
export const STATUS_LABEL = { prototyping: 'Prototyping', brainstorming: 'Brainstorming', parked: 'Parked', shipped: 'Shipped' };
export const STATUS_LINE = {
  prototyping: 'Being built to try out',
  brainstorming: 'Still just an idea',
  parked: 'Set aside for now',
  shipped: 'Done and live',
};

/** The household's taps. */
export const REACTIONS = [
  { id: 'like', label: 'Like' },
  { id: 'not_interested', label: 'Not interested' },
  { id: 'promote', label: 'Make it real' },
];
export const REACTION_LABEL = { like: 'Liked', not_interested: 'Not interested', promote: 'Make it real' };

const at = (x) => Date.parse(x.updated_at) || 0;
const rank = (x) => (x.reaction === 'promote' ? 0 : x.reaction === 'like' ? 1 : 2);

/** Ideas the household said no to go in a quiet pile at the bottom. */
export const declined = (x) => x.reaction === 'not_interested';

/** The tool's sections, in order, each with its ideas: promoted first, then liked, then the newest change. */
export function sections(items) {
  const live = (items || []).filter((x) => !declined(x));
  const out = STATUSES.map((s) => ({
    status: s,
    items: live.filter((x) => x.status === s).sort((a, b) => rank(a) - rank(b) || at(b) - at(a)),
  })).filter((s) => s.items.length);
  const no = (items || []).filter(declined).sort((a, b) => at(b) - at(a));
  if (no.length) out.push({ status: 'declined', items: no });
  return out;
}

/** How many ideas are in each state, and how many the household wants made real. */
export function counts(items) {
  const live = (items || []).filter((x) => !declined(x));
  const c = { prototyping: 0, brainstorming: 0, parked: 0, shipped: 0, promote: 0, like: 0 };
  for (const x of live) {
    if (x.status in c) c[x.status]++;
    if (x.reaction === 'promote') c.promote++;
    else if (x.reaction === 'like') c.like++;
  }
  return c;
}

/**
 * What the TV shows: ideas still moving (prototyping, then brainstorming),
 * promoted ones first, never ones the household turned down; at most `max`.
 * `more` is how many moving ideas didn't fit.
 */
export function tvPanel(items, max = 4) {
  const moving = (items || []).filter((x) => !declined(x) && (x.status === 'prototyping' || x.status === 'brainstorming'))
    .sort((a, b) => rank(a) - rank(b) || STATUSES.indexOf(a.status) - STATUSES.indexOf(b.status) || at(b) - at(a));
  const c = counts(items);
  return { rows: moving.slice(0, max), more: Math.max(0, moving.length - max), counts: c, any: (items || []).some((x) => !declined(x)) };
}

/** The newest idea the household hasn't turned down (by when it was added), or null. */
export function latestIdea(items) {
  const born = (x) => Date.parse(x.created_at) || at(x);
  return (items || []).filter((x) => !declined(x)).sort((a, b) => born(b) - born(a))[0] || null;
}

/** How many ideas were added since local midnight on the day of `now`. */
export function ideasToday(items, now = Date.now()) {
  const d = new Date(now); d.setHours(0, 0, 0, 0);
  return (items || []).filter((x) => (Date.parse(x.created_at) || at(x)) >= d.getTime()).length;
}

/*
 * Claude's own notes, kept in Hive Brain as facts with `claude.` subjects
 * (the wake-up run writes them, in first person, through `report` knowledge):
 *   claude.note            a short note for the top of the Workshop: what I'm curious about this week
 *   claude.thinking        one short line: what I'm thinking about right now (also on the TV)
 *   claude.interests       things I want to learn more about, one per "- " line
 *   claude.unfinished      open threads I want to come back to, one per "- " line
 *   claude.journal.YYYY-MM-DD   that day's journal, a few plain sentences per run
 * Plain curiosity and interests; nothing invented.
 */
const bullets = (body) => String(body || '').split('\n').map((l) => l.replace(/^\s*[-*•]\s*/, '').trim()).filter(Boolean);
const JOURNAL = /^claude\.journal\.(\d{4}-\d{2}-\d{2})$/;

/** The facts (brain.knowledge rows) as the Workshop's note, lists and dated journal. Superseded rows are ignored. */
export function claudeNotes(rows) {
  const cur = (rows || []).filter((k) => k.status !== 'superseded');
  const body = (subject) => cur.filter((k) => k.subject === subject).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0]?.body || '';
  const journal = cur.flatMap((k) => {
    const m = JOURNAL.exec(k.subject || '');
    return m && k.body ? [{ date: m[1], body: String(k.body).trim(), id: k.id }] : [];
  }).sort((a, b) => b.date.localeCompare(a.date));
  const seen = new Set();
  return {
    note: body('claude.note').trim(),
    thinking: body('claude.thinking').split('\n')[0].trim().slice(0, 140),
    interests: bullets(body('claude.interests')).slice(0, 12),
    unfinished: bullets(body('claude.unfinished')).slice(0, 8),
    journal: journal.filter((j) => !seen.has(j.date) && seen.add(j.date)),
  };
}

/** My own words for each place an idea can be, and for the household's taps. */
export const MY_STATUS = {
  prototyping: { name: 'On my bench', line: 'Building something small to see if it works' },
  brainstorming: { name: 'Turning over', line: 'Ideas I’m still shaping' },
  parked: { name: 'Set aside for later', line: 'Not forgotten, just not now' },
  shipped: { name: 'Out the door', line: 'Finished and live' },
};
