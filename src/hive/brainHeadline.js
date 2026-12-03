/**
 * A few words on what a Hive Brain event did, for the Brain feed and a
 * session's timeline: "Merged orbit spacing fix" rather than "reply".
 *
 *   1. The event's own headline (payload.headline: the reporter's, or one
 *      Hive wrote from the summary when it arrived; netlify/lib/brainHeadline.mjs).
 *   2. Otherwise the summary's first clause, cut to a few words.
 *   3. Otherwise something the event and its session say: "Started Plan the
 *      garden", "Answered: Pick a design", "Subagent done: Explore".
 *
 * Returns '' for events that say nothing worth a line (a session's container
 * stopping, a turn that ended without words); the feed leaves those out.
 * A person's prompt is never put into words.
 */

const WORDS = 4;

/* Words a short line shouldn't end on. */
const DANGLING = /^(?:and|or|to|the|a|an|of|for|with|in|on|at|so|but|from|by|into|is|was|are)$/i;

/** At most `n` words, never ending on "and" or "the". */
const words = (t, n) => {
  let w = String(t ?? '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean).slice(0, n);
  while (w.length > 1 && DANGLING.test(w[w.length - 1])) w = w.slice(0, -1);
  return w.join(' ').replace(/[.,;:!]+$/, '');
};

/* Openers that say nothing about what happened. */
const FILLER = /^(?:(?:ok(?:ay)?|done|great|good news|all set|got it|got your picks?|update|status|quick update|heads up)[,.:!—-]+\s*|(?:i(?:'ve| have)?|we(?:'ve| have)?)\s+(?:just\s+)?(?=\w))/i;

/** The summary's first clause, at most a few words: "PR #80 is merged". */
export function shortSummary(text, n = WORDS) {
  let s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  s = s.replace(/^[#>*\-\s]+/, '');
  // First sentence, then the first clause of it.
  s = s.split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])/)[0];
  const clause = s.split(/\s*(?:[;:]|,\s+(?:so|and|but|which|because)\s|\s[—–]\s|\s-\s)\s*/)[0];
  if (clause.split(' ').length >= 2) s = clause;
  const stripped = s.replace(FILLER, '');
  if (stripped.split(' ').length >= 2) s = stripped;
  s = s.replace(/[.!:,;]+$/, '');
  s = s.charAt(0).toUpperCase() + s.slice(1);
  return words(s, n);
}

/** The ask this answer answered: the last YOU line on the same work before it. */
function askBefore(e, earlier) {
  const t = String(e.at);
  return (earlier || [])
    .filter((x) => x.node_id === e.node_id && x.next_owner === 'you' && x.next_line && String(x.at) < t)
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))[0]?.next_line || '';
}

/**
 * A few words on what event `e` did. `node` is its session (for a title),
 * `events` the other events heard (to find what an answer answered).
 */
export function headline(e, { node = null, events = [] } = {}) {
  if (!e) return '';
  if (e.type === 'prompt') return 'New message';
  // Stored headlines from before the four-word rule get the same cut.
  const own = shortSummary(String(e.headline ?? e.payload?.headline ?? '').split(/\s*[,;]\s+/)[0]);
  if (own) return own;
  const said = shortSummary(e.summary);
  const title = words(node?.title, 3);
  switch (e.type) {
    case 'start':
      return said || (title ? `Started ${title}` : 'Started');
    case 'answered': {
      const ask = askBefore(e, events);
      return ask ? `Answered: ${words(ask, 3)}` : 'You answered';
    }
    case 'subagent_start':
      return said || (title ? `Subagent: ${words(title, 2)}` : 'Subagent started');
    case 'subagent_stop':
      return said || (title ? `Subagent done: ${words(title, 2)}` : 'Subagent done');
    case 'done':
      return said || (title ? `Finished ${title}` : 'Finished');
    case 'learned':
      return said || 'Learned something';
    case 'end':
      return '';
    default:
      // A reply, update, decision or note: only worth a line with words.
      if (said) return said;
      return e.next_line ? words(e.next_line, 4) : '';
  }
}
