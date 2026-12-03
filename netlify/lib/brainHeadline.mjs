/*
 * A few words on what happened, for each Hive Brain event: the line the
 * Brain feed shows instead of a bare "started", "replied" or "answered".
 *
 * A reporter may send its own (event.payload.headline, or `headline` on the
 * connector's report tool). When it doesn't and the event has a summary,
 * Claude writes one from the summary. It is best-effort: a missing key, a
 * slow answer or a refusal leaves the event without one, and the page
 * derives a line itself (src/hive/brainHeadline.js).
 *
 * Never for private events or a person's prompt: those stay out of the call.
 *
 * Environment: ANTHROPIC_API_KEY.
 */
import Anthropic from '@anthropic-ai/sdk';

export const HEADLINE_MODEL = 'claude-haiku-5-5';
export const HEADLINE_MAX = 36;
const TIMEOUT_MS = 2500;

const SYSTEM = `You write the headline for one line of an activity feed. You get a short report from an AI assistant about work it did for a household (apps, a farm, trips, meals).
Reply with only the headline: 2 to 4 words saying what happened or was decided, past tense where it fits, like "Merged orbit fix", "Linked 18 bulls", "Asked for design pick", "Shipped Hive #81".
Never more than 4 words. Plain words, American spelling, sentence case, no quotes, no period at the end, no emoji. Keep one name or number that matters, drop the rest.`;

/* Words a short headline shouldn't end on. */
const DANGLING = /^(?:and|or|to|the|a|an|of|for|with|in|on|at|so|but|from|by|into|is|was|are)$/i;

/** At most `n` words: the part before a comma or dash first, then the first words, never ending on "and" or "the". */
export function fewWords(text, n = 4) {
  let s = String(text ?? '').replace(/\s+/g, ' ').trim();
  const head = s.split(/\s*(?:[,;:]|\s[—–-]\s)\s*/)[0];
  if (head.split(' ').length >= 2) s = head;
  let w = s.split(' ').filter(Boolean).slice(0, n);
  while (w.length > 1 && DANGLING.test(w[w.length - 1])) w = w.slice(0, -1);
  return w.join(' ').replace(/[.,;:!]+$/, '');
}

/** A headline cleaned up: one line, no wrapping quotes or end period, at most four words and HEADLINE_MAX characters. */
export function tidyHeadline(t) {
  let s = String(t ?? '').split('\n').map((l) => l.trim()).find(Boolean) || '';
  s = s.replace(/^headline:\s*/i, '').replace(/^["'“‘`*]+|["'”’`*]+$/g, '').replace(/\s+/g, ' ').trim().replace(/[.。]+$/, '');
  s = fewWords(s, 4);
  if (s.length > HEADLINE_MAX) s = s.slice(0, HEADLINE_MAX).replace(/\s+\S*$/, '');
  return s;
}

/** Whether an event may get a written headline: it has a summary and is neither private nor a prompt. */
export function wantsHeadline(e, { privateReport = false } = {}) {
  if (!e || typeof e !== 'object' || privateReport) return false;
  if (e.private === true || e.private === 'true' || e.type === 'prompt') return false;
  if (e.payload && typeof e.payload === 'object' && tidyHeadline(e.payload.headline)) return false;
  return typeof e.summary === 'string' && e.summary.trim().length > 0;
}

let shared;
const client = () => (shared ??= new Anthropic({ timeout: TIMEOUT_MS, maxRetries: 0 }));

/** Claude's few words for a summary, or '' when that isn't possible right now. */
export async function writeHeadline(summary, { claude, model = HEADLINE_MODEL } = {}) {
  if (!claude && !process.env.ANTHROPIC_API_KEY) return '';
  try {
    const r = await (claude || client()).messages.create({
      model,
      max_tokens: 24,
      system: SYSTEM,
      messages: [{ role: 'user', content: String(summary).slice(0, 1200) }],
    });
    if (r.stop_reason === 'refusal') return '';
    return tidyHeadline((r.content || []).filter((b) => b.type === 'text').map((b) => b.text).join(' '));
  } catch {
    return '';
  }
}

/**
 * The report `p` (brain.report's shape) with event.payload.headline set:
 * the reporter's own, tidied, or one Claude wrote from the summary.
 * Returns `p` unchanged when there's nothing to add.
 */
export async function withHeadline(p, opts = {}) {
  const e = p?.event;
  if (!e || typeof e !== 'object' || Array.isArray(e)) return p;
  const payload = e.payload && typeof e.payload === 'object' && !Array.isArray(e.payload) ? e.payload : {};
  const own = tidyHeadline(payload.headline);
  if (own) return own === payload.headline ? p : { ...p, event: { ...e, payload: { ...payload, headline: own } } };
  if (!wantsHeadline(e, { privateReport: p.visibility === 'private' })) return p;
  const headline = await writeHeadline(e.summary, opts);
  return headline ? { ...p, event: { ...e, payload: { ...payload, headline } } } : p;
}
