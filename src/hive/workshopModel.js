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
