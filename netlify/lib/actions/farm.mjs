/*
 * GalaxyFarm's chores through the chatbot: today's board, and ticking chores
 * done (or back), through the same board API the fridge board uses
 * (GalaxyFarm apps/web/app/api/board/v1; Hive's netlify/functions/act.mjs).
 * The tick is the kiosk's own write, so it reaches every farm screen.
 */
import { listOf } from './util.mjs';

const SLOTS = ['owed', 'morning', 'midday', 'evening', 'night'];
const SLOT_NAME = { owed: 'Left from before', morning: 'Morning', midday: 'Midday', evening: 'Evening', night: 'Night' };

async function board(ctx) {
  const r = await ctx.fetchApp('galaxyfarm', '/api/board/v1');
  if (r.status !== 200) throw new Error(r.status === 401 || r.status === 403 ? "GalaxyFarm didn't let Hive in for you" : `GalaxyFarm didn't answer (${r.status})`);
  return r.body?.chores || [];
}

/** Today's chores, by time of day. */
export function choresText(chores) {
  if (!chores.length) return 'No chores on the farm board today.';
  const left = chores.filter((c) => !c.done).length;
  const out = [`${left} of ${chores.length} chores still to do today:`];
  for (const slot of [...SLOTS, null]) {
    const here = chores.filter((c) => (slot ? c.slot === slot : !SLOTS.includes(c.slot)));
    if (!here.length) continue;
    out.push(`${slot ? SLOT_NAME[slot] : 'Any time'}:`);
    for (const c of here) out.push(`- [${c.done ? 'x' : ' '}] ${c.title}${c.detail ? ` (${c.detail})` : ''} · id ${c.id}`);
  }
  return out.join('\n');
}

export const actions = [
  {
    name: 'farm_chores',
    title: "Today's farm chores",
    description: "GalaxyFarm's chore board for today, by time of day, with what's done and ids for ticking them off.",
    inputSchema: { type: 'object', properties: {} },
    async run(ctx) {
      return choresText(await board(ctx));
    },
  },
  {
    name: 'farm_tick_chores',
    title: 'Tick farm chores done',
    description: "Draft ticking today's chores done on GalaxyFarm's board (or back to not done). Ids from farm_chores.",
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string', maxLength: 200 }, minItems: 1, maxItems: 40 },
        done: { type: 'boolean', default: true },
      },
      required: ['ids'],
    },
    async prepare(ctx, a) {
      const chores = await board(ctx);
      const byId = new Map(chores.map((c) => [c.id, c]));
      const ids = [...new Set(listOf(a.ids))];
      const missing = ids.filter((id) => !byId.has(id));
      if (missing.length) return { error: `Not on today's board: ${missing.join(', ')}. Read farm_chores again for the ids.` };
      const done = a.done !== false;
      const items = ids.map((id) => ({ id, title: byId.get(id).title }));
      const already = items.filter((i) => Boolean(byId.get(i.id).done) === done);
      return {
        plan: { kind: 'chores', done, items, label: `${items.length} chore${items.length > 1 ? 's' : ''}` },
        summary: `${done ? 'Tick done' : 'Mark not done'} on the farm board:\n${items.map((i) => `- ${i.title}`).join('\n')}`,
        warnings: already.length ? [`Already ${done ? 'done' : 'not done'}: ${already.map((i) => i.title).join(', ')}.`] : [],
      };
    },
  },
];

export async function commitFarm(ctx, plan) {
  const done = [];
  for (const it of plan.items) {
    const r = await ctx.fetchApp('galaxyfarm', `/api/board/v1/chores/${encodeURIComponent(it.id)}`, { method: 'POST', body: { done: plan.done } });
    if (r.status !== 200) {
      const why = r.status === 404 ? "it's no longer on today's board" : r.body?.detail || r.body?.error || r.status;
      throw new Error(`Stopped at "${it.title}": ${why}${done.length ? `. Done before it: ${done.join(', ')}` : ''}`);
    }
    done.push(it.title);
  }
  return `${plan.done ? 'Ticked done' : 'Marked not done'}: ${done.join(', ')}.`;
}
