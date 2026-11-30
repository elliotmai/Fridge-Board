/*
 * The household's decisions, from Hive Brain: facts recorded under a
 * `decision.` subject (the `decide` tool, ../brainMcp.mjs) and the decision
 * moments chats and sessions reported. Read as the person, so private ones
 * are only theirs.
 */
import { clip } from './util.mjs';

const day = (t) => new Date(t).toISOString().slice(0, 10);

export function decisionsText(facts, moments) {
  if (!facts.length && !moments.length) return 'No decisions recorded yet.';
  const out = [];
  if (facts.length) {
    out.push('Decided:');
    for (const f of facts) out.push(`- ${f.title} (${day(f.at)}${f.who ? `, ${f.who}` : ''})${f.subject ? ` · ${f.subject}` : ''}\n  ${String(f.body).replace(/\s+/g, ' ').slice(0, 400)}`);
  }
  if (moments.length) {
    out.push(...(facts.length ? [''] : []), 'Decision moments in chats and sessions:');
    for (const m of moments) out.push(`- ${day(m.at)} · ${m.who}${m.about ? ` (${m.about})` : ''}: ${m.summary}`);
  }
  return out.join('\n');
}

export const actions = [
  {
    name: 'decisions',
    title: "The household's decisions",
    description: 'What the household has decided, newest first: decisions recorded with decide, and the decision moments chats and work sessions reported. Filter by words to answer "what did we decide about …?".',
    inputSchema: {
      type: 'object',
      properties: {
        about: { type: 'string', maxLength: 100, description: 'Words to look for, like "chickens" or "Lisbon".' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 15 },
      },
    },
    async run(ctx, a) {
      const q = clip(a.about, 100);
      const like = `%${q.replace(/[%_\\]/g, ' ')}%`;
      const limit = Number.isInteger(a.limit) ? Math.min(Math.max(a.limit, 1), 50) : 15;
      const [facts, moments] = await ctx.as(async (tx) => [
        await tx`select k.title, k.body, k.subject, k.created_at as at, p.display_name as who
                 from brain.knowledge k left join core.profiles p on p.id = k.owner_id
                 where k.status = 'current' and k.subject like 'decision.%'
                   and (${q} = '' or k.title ilike ${like} or k.body ilike ${like} or k.subject ilike ${like})
                 order by k.created_at desc limit ${limit}`,
        await tx`select e.summary, e.at, n.title as who, a.title as about
                 from brain.events e join brain.nodes n on n.id = e.node_id left join brain.nodes a on a.id = e.to_node_id
                 where e.type = 'decision' and e.summary is not null
                   and (${q} = '' or e.summary ilike ${like} or n.title ilike ${like})
                 order by e.at desc limit ${limit}`,
      ]);
      return decisionsText(facts, moments);
    },
  },
];
