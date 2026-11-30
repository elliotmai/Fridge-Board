/*
 * KitchenHub through the chatbot: read a recipe page or a reel, add a recipe,
 * find recipes; read, plan, move and remove meals; check the pantry; read the
 * shopping list, add to it, tick things off and remove them.
 *
 * Adding goes through KitchenHub's own board API as the person (a Hive pass),
 * so recipes are parsed and built by KitchenHub's import code, not a copy of
 * it (mykitchenhub netlify/lib/boardRecipes.mjs, docs/BOARD_API.md). Reading
 * the library is a plain query as the person (./person.mjs).
 */
import { clip, isDate, listOf, todayIn } from './util.mjs';

/** The recipe format KitchenHub imports (RECIPE_FORMAT_PROMPT in mykitchenhub src/utils/recipeImport.js). */
export const RECIPE_FORMAT = `# Recipe Name
One or two sentences describing the dish.

Source: <the page or reel's address>
**Servings** 4
**Prep Time** 15m
**Cook Time** 30m
**Category** dinner, pasta
**Cuisine** italian
**Difficulty** easy

## Ingredients
* 2 cups all-purpose flour
* 1 tsp salt

## Instructions
1. First step.
2. Second step.

## Notes
Optional tips, swaps, or storage advice.

Rules: one ingredient per bullet, starting with the amount and unit (tsp, tbsp, cup, oz, lb, g, ml, clove, can). Difficulty is easy, medium or hard. Times like 45m or 1h 10m.`;

/** Call KitchenHub's board API as the person: { status, body }. */
async function kitchen(ctx, path, body, method = 'POST') {
  return ctx.fetchApp('kitchenhub', path, { method, body });
}

export const MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack'];
const MEAL_ORDER = Object.fromEntries(MEAL_TYPES.map((t, i) => [t, i]));

function addDays(d, n) {
  const t = new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
const weekday = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });

/** One meal as a line. */
export const mealLine = (m) => `- ${m.date} ${weekday(m.date)} ${m.mealType || 'dinner'}: ${m.recipeName}${m.servings ? ` (serves ${m.servings})` : ''}${m.status && m.status !== 'planned' ? ` [${m.status}]` : ''}${m.notes ? ` · ${m.notes}` : ''} · id ${m.id}`;

/** Meals between two days, in order. */
export function mealsList(rows) {
  return [...rows].sort((a, b) => a.date.localeCompare(b.date) || (MEAL_ORDER[a.mealType] ?? 9) - (MEAL_ORDER[b.mealType] ?? 9));
}

async function loadMeals(ctx, from, to) {
  const rows = await ctx.as((tx) => tx`
    select split_part(path, '/', 2) as id, data ->> 'date' as date, data ->> 'mealType' as "mealType",
           data ->> 'recipeName' as "recipeName", (data ->> 'servings')::numeric as servings,
           data ->> 'status' as status, data ->> 'notes' as notes, data ->> 'recipeId' as "recipeId"
    from kitchen.docs
    where path like 'mealPlanEntries/%' and data ->> 'date' between ${from} and ${to}`);
  return mealsList(rows.map((r) => ({ ...r, servings: r.servings === null ? null : Number(r.servings) })));
}

async function loadMeal(ctx, id) {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(String(id || ''))) return null;
  const [m] = await ctx.as((tx) => tx`
    select split_part(path, '/', 2) as id, data ->> 'date' as date, data ->> 'mealType' as "mealType",
           data ->> 'recipeName' as "recipeName", (data ->> 'servings')::numeric as servings,
           data ->> 'status' as status, data ->> 'notes' as notes
    from kitchen.docs where path = ${`mealPlanEntries/${id}`}`);
  return m ? { ...m, servings: m.servings === null ? null : Number(m.servings) } : null;
}

/** What a meal change would do, in words; null when it changes nothing. */
export function mealChange(before, a) {
  const patch = {};
  const said = [];
  if (a.date !== undefined && a.date !== before.date) { patch.date = a.date; said.push(`move it from ${before.date} to ${a.date}`); }
  if (a.meal_type !== undefined && a.meal_type !== before.mealType) { patch.mealType = a.meal_type; said.push(`make it ${a.meal_type} instead of ${before.mealType}`); }
  if (a.servings !== undefined && Number(a.servings) !== Number(before.servings)) { patch.servings = Number(a.servings); said.push(`serve ${a.servings} instead of ${before.servings} (its shopping rescales)`); }
  if (a.notes !== undefined && a.notes !== (before.notes || '')) { patch.notes = clip(a.notes, 1000); said.push(a.notes ? `note "${clip(a.notes, 1000)}"` : 'clear the note'); }
  if (a.status !== undefined && a.status !== (before.status || 'planned')) { patch.status = a.status; said.push(`mark it ${a.status}`); }
  return said.length ? { patch, said } : null;
}

const minutes = (n) => (Number.isFinite(n) && n > 0 ? (n >= 60 ? `${Math.floor(n / 60)}h ${n % 60 ? `${n % 60}m` : ''}`.trim() : `${n}m`) : null);

/** The draft card for a recipe KitchenHub would save. */
export function recipeSummary(r, duplicateOf) {
  const times = [minutes(r.prepTime) && `prep ${minutes(r.prepTime)}`, minutes(r.cookTime) && `cook ${minutes(r.cookTime)}`].filter(Boolean).join(', ');
  const lines = [
    `Add to KitchenHub's recipe library: ${r.name}`,
    [r.servings && `serves ${r.servings}`, times, r.difficulty].filter(Boolean).join(' · '),
    `${r.ingredients.length} ingredient${r.ingredients.length === 1 ? '' : 's'}: ${r.ingredients.slice(0, 8).map((i) => i.text || i.name).join('; ')}${r.ingredients.length > 8 ? '; …' : ''}`,
    `${r.instructions.length} step${r.instructions.length === 1 ? '' : 's'}`,
  ];
  if (r.tags?.length) lines.push(`Tags: ${r.tags.join(', ')} (meat and allergen tags are added on save)`);
  if (r.sourceUrl) lines.push(`From ${r.sourceUrl}`);
  if (r.imageUrl) lines.push('With the page\'s photo as its cover');
  return { summary: lines.filter(Boolean).join('\n'), warnings: duplicateOf ? [`The library already has "${duplicateOf.name}".`] : [] };
}

export const actions = [
  {
    name: 'kitchen_read_recipe_page',
    title: 'Read a recipe page or reel',
    description: "Fetch a recipe link (a recipe site, an Instagram reel, a TikTok, a YouTube video) through KitchenHub. Returns the page's recipe when it has a structured one, else the post's caption, where reels usually write the recipe. Then write the recipe out in KitchenHub's format and call kitchen_add_recipe. If the caption has no recipe, say so and ask for a screenshot of the recipe instead of guessing.",
    inputSchema: { type: 'object', properties: { url: { type: 'string', maxLength: 2000 } }, required: ['url'] },
    async run(ctx, a) {
      if (!/^https?:\/\//.test(String(a.url || ''))) return { error: 'url must be a web address.' };
      const r = await kitchen(ctx, '/recipe-page', { url: a.url });
      if (r.status !== 200) return { error: `KitchenHub couldn't read that page: ${r.body?.error || r.status}` };
      const p = r.body;
      const head = [`Page: ${p.pageUrl}`, p.imageUrl && `Photo: ${p.imageUrl} (pass it as image_url to use it as the cover)`].filter(Boolean);
      if (p.recipe) {
        const x = p.recipe;
        return [...head, '', `Structured recipe found: ${x.name}`, x.description || '', `Servings: ${x.servings ?? '?'} · prep ${x.prepTime ?? '?'} min · cook ${x.cookTime ?? '?'} min`, x.tags?.length ? `Tags: ${x.tags.join(', ')}` : '',
          'Ingredients:', ...x.ingredients.map((i) => `- ${i}`), 'Instructions:', ...x.instructions.map((s, n) => `${n + 1}. ${s}`),
          '', `Write it in this format for kitchen_add_recipe:\n${RECIPE_FORMAT}`].join('\n');
      }
      return [...head, `Title: ${p.title || '(none)'}`, '', 'No structured recipe on this page. Its caption:', p.caption || '(no caption could be read)', '',
        `If the caption holds a recipe, write it in this format for kitchen_add_recipe:\n${RECIPE_FORMAT}`].join('\n');
    },
  },
  {
    name: 'kitchen_add_recipe',
    title: "Add a recipe to KitchenHub",
    description: `Draft a recipe for the household's KitchenHub library, from a page, a reel's caption, a photo of a recipe card or cookbook, or what the person tells you. Write it in exactly this Markdown format:\n\n${RECIPE_FORMAT}`,
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        markdown: { type: 'string', maxLength: 40000, description: 'One recipe in the format above.' },
        image_url: { type: 'string', maxLength: 2000, description: "The page's photo, to use as the cover." },
      },
      required: ['markdown'],
    },
    async prepare(ctx, a) {
      const markdown = clip(a.markdown, 40000);
      const imageUrl = /^https?:\/\//.test(String(a.image_url || '')) ? a.image_url : undefined;
      const r = await kitchen(ctx, '/recipes', { markdown, imageUrl, dryRun: true });
      if (r.status === 400) return { error: `KitchenHub can't read that recipe: ${r.body?.error}` };
      if (r.status !== 200) return { error: `KitchenHub didn't answer (${r.status}).` };
      const { summary, warnings } = recipeSummary(r.body.recipe, r.body.duplicateOf);
      return { plan: { kind: 'recipe', markdown, imageUrl, label: r.body.recipe.name }, summary, warnings };
    },
  },
  {
    name: 'kitchen_add_shopping',
    title: 'Add to the KitchenHub shopping list',
    description: "Draft items for the household's shopping list, one per entry, each a short line like \"2 lb chicken thighs\" or \"eggs\".",
    write: true,
    inputSchema: {
      type: 'object',
      properties: { items: { type: 'array', items: { type: 'string', maxLength: 200 }, minItems: 1, maxItems: 40 } },
      required: ['items'],
    },
    async prepare(_ctx, a) {
      const items = listOf(a.items).map((i) => clip(i, 200)).filter(Boolean).slice(0, 40);
      if (!items.length) return { error: 'items needs at least one thing to buy.' };
      return {
        plan: { kind: 'shopping', items, label: `${items.length} shopping item${items.length > 1 ? 's' : ''}` },
        summary: `Add to the KitchenHub shopping list:\n${items.map((i) => `- ${i}`).join('\n')}`,
        warnings: [],
      };
    },
  },
  {
    name: 'kitchen_find_recipes',
    title: "Find recipes in KitchenHub",
    description: "Search the household's recipe library by name, ingredient or tag. Returns names, tags and ids.",
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: 100, description: 'Words in the name or an ingredient.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Only recipes with all of these tags (lower case, like "beef", "gluten-free").' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 15 },
      },
    },
    async run(ctx, a) {
      const q = clip(a.query, 100);
      const tags = listOf(a.tags).map((t) => clip(t, 40).toLowerCase()).filter(Boolean);
      const limit = Number.isInteger(a.limit) ? Math.min(Math.max(a.limit, 1), 50) : 15;
      const like = `%${q.replace(/[%_\\]/g, ' ')}%`;
      const rows = await ctx.as((tx) => tx`
        select split_part(path, '/', 2) as id, data ->> 'name' as name, data -> 'tags' as tags,
               coalesce((data ->> 'favorite')::boolean, false) as favorite
        from kitchen.docs
        where path like 'recipes/%'
          and (${q} = '' or data ->> 'name' ilike ${like} or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(data -> 'ingredients') = 'array' then data -> 'ingredients' else '[]'::jsonb end) i
                                  where i ->> 'name' ilike ${like}))
          and (cardinality(${tags}::text[]) = 0 or data -> 'tags' ?& ${tags}::text[])
        order by favorite desc, data ->> 'name'
        limit ${limit}`);
      if (!rows.length) return `No recipes match${q ? ` "${q}"` : ''}${tags.length ? ` with ${tags.join(', ')}` : ''}.`;
      return rows.map((r) => `- ${r.favorite ? '★ ' : ''}${r.name}${r.tags?.length ? ` (${r.tags.join(', ')})` : ''} · id ${r.id}`).join('\n');
    },
  },
  {
    name: 'kitchen_meal_plan',
    title: 'The KitchenHub meal plan',
    description: 'The household\'s planned meals for a range of days (default: today and the next six), with ids for changing them.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'First day, YYYY-MM-DD. Default today.' },
        to: { type: 'string', description: 'Last day, YYYY-MM-DD. Default six days after from.' },
      },
    },
    async run(ctx, a) {
      const from = a.from || todayIn(ctx.tz, ctx.now());
      const to = a.to || addDays(from, 6);
      if (!isDate(from) || !isDate(to)) return { error: 'from and to must be YYYY-MM-DD.' };
      if (to < from) return { error: 'to is before from.' };
      if (addDays(from, 62) < to) return { error: 'Ask for at most two months at a time.' };
      const meals = await loadMeals(ctx, from, to);
      if (!meals.length) return `Nothing planned from ${from} to ${to}.`;
      return `${meals.length} meal${meals.length > 1 ? 's' : ''} planned, ${from} to ${to}:\n${meals.map(mealLine).join('\n')}`;
    },
  },
  {
    name: 'kitchen_plan_meal',
    title: 'Plan a meal in KitchenHub',
    description: 'Draft a meal on the plan for a day. Prefer a library recipe (its id from kitchen_find_recipes), so its ingredients go on the week\'s shopping list; a free-text name works for something without a recipe.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'YYYY-MM-DD' },
        meal_type: { type: 'string', enum: MEAL_TYPES, default: 'dinner' },
        recipe_id: { type: 'string', description: 'A recipe id from kitchen_find_recipes.' },
        name: { type: 'string', maxLength: 200, description: 'The meal, when it has no recipe in the library.' },
        servings: { type: 'number', minimum: 1, maximum: 100, description: "Default: the recipe's own servings." },
        notes: { type: 'string', maxLength: 1000 },
      },
      required: ['date'],
    },
    async prepare(ctx, a) {
      if (!isDate(a.date)) return { error: 'date must be YYYY-MM-DD.' };
      if (!a.recipe_id && !clip(a.name, 200)) return { error: 'Give a recipe_id (from kitchen_find_recipes) or a name.' };
      const send = { date: a.date, mealType: a.meal_type || 'dinner', recipeId: a.recipe_id || undefined, recipeName: clip(a.name, 200) || undefined, servings: a.servings, notes: clip(a.notes, 1000) || undefined };
      const r = await kitchen(ctx, '/meals', { ...send, dryRun: true });
      if (r.status === 404) return { error: 'No recipe with that id in the library. Use kitchen_find_recipes for the id.' };
      if (r.status !== 200) return { error: `KitchenHub refused it: ${r.body?.error || r.status}` };
      const m = r.body.meal;
      const others = (await loadMeals(ctx, a.date, a.date)).filter((x) => x.mealType === m.mealType && x.status !== 'skipped');
      return {
        plan: { kind: 'meal-add', send, label: `${m.recipeName} on ${m.date}` },
        summary: [
          `Plan in KitchenHub: ${m.recipeName}, ${m.mealType} on ${m.date} (${weekday(m.date)}), serves ${m.servings}`,
          m.recipeId ? `Its ${r.body.shopping} ingredient${r.body.shopping === 1 ? '' : 's'} go on that week's shopping list (less what the kitchen has).` : 'A free-text meal: nothing is added to the shopping list.',
          ...(m.notes ? [`Note: ${m.notes}`] : []),
        ].join('\n'),
        warnings: others.map((x) => `${x.date} already has ${x.recipeName} for ${x.mealType}.`),
      };
    },
  },
  {
    name: 'kitchen_change_meal',
    title: 'Change or remove a planned meal',
    description: 'Draft a change to one planned meal (its id from kitchen_meal_plan): move it to another day, change the sitting or servings, add a note, mark it cooked or skipped, or remove it from the plan.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        meal_id: { type: 'string' },
        date: { type: 'string', description: 'Move it to this day, YYYY-MM-DD.' },
        meal_type: { type: 'string', enum: MEAL_TYPES },
        servings: { type: 'number', minimum: 1, maximum: 100 },
        notes: { type: 'string', maxLength: 1000 },
        status: { type: 'string', enum: ['planned', 'cooked', 'skipped'] },
        remove: { type: 'boolean', description: 'Take the meal off the plan altogether.' },
      },
      required: ['meal_id'],
    },
    async prepare(ctx, a) {
      const before = await loadMeal(ctx, a.meal_id);
      if (!before) return { error: 'No planned meal with that id. Use kitchen_meal_plan for the ids.' };
      if (a.date !== undefined && !isDate(a.date)) return { error: 'date must be YYYY-MM-DD.' };
      const was = `${before.recipeName}, ${before.mealType} on ${before.date}`;
      if (a.remove === true) {
        return { plan: { kind: 'meal-remove', id: before.id, before, label: was }, summary: `Remove from the KitchenHub meal plan: ${was}. Its shopping comes off the list too.`, warnings: [] };
      }
      const change = mealChange(before, a);
      if (!change) return { error: 'That changes nothing about the meal.' };
      return { plan: { kind: 'meal-change', id: before.id, patch: change.patch, before, label: was }, summary: `Change ${was}: ${change.said.join('; ')}.`, warnings: [] };
    },
  },
  {
    name: 'kitchen_pantry',
    title: "What's in the kitchen",
    description: "Check the household's KitchenHub inventory (fridge, freezer, pantry): whether there's something, how much, where, and when it expires. With expiring_within_days, what needs using up.",
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: 100, description: 'Words in the item name, like "milk" or "chicken".' },
        location: { type: 'string', maxLength: 60, description: 'Only one place, like "freezer" or "pantry".' },
        expiring_within_days: { type: 'integer', minimum: 0, maximum: 60 },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 40 },
      },
    },
    async run(ctx, a) {
      const q = clip(a.query, 100);
      const like = `%${q.replace(/[%_\\]/g, ' ')}%`;
      const loc = clip(a.location, 60);
      const locLike = `%${loc.replace(/[%_\\]/g, ' ')}%`;
      const days = Number.isInteger(a.expiring_within_days) ? a.expiring_within_days : null;
      const today = todayIn(ctx.tz, ctx.now());
      const until = days === null ? null : addDays(today, days);
      const limit = Number.isInteger(a.limit) ? Math.min(Math.max(a.limit, 1), 100) : 40;
      const rows = await ctx.as((tx) => tx`
        select data ->> 'name' as name, data ->> 'quantity' as quantity, data ->> 'unit' as unit,
               coalesce(data ->> 'locationName', data ->> 'locationType') as place,
               left(coalesce(data ->> 'expiresAt', data ->> 'expirationDate'), 10) as expires,
               coalesce((data ->> 'alwaysHave')::boolean, false) as always
        from kitchen.docs
        where path like 'inventory/%'
          and (${q} = '' or data ->> 'name' ilike ${like} or data ->> 'normalized' ilike ${like})
          and (${loc} = '' or coalesce(data ->> 'locationName', '') ilike ${locLike} or coalesce(data ->> 'locationType', '') ilike ${locLike})
          and (${until}::text is null or left(coalesce(data ->> 'expiresAt', data ->> 'expirationDate'), 10) <= ${until})
        order by left(coalesce(data ->> 'expiresAt', data ->> 'expirationDate'), 10) nulls last, data ->> 'name'
        limit ${limit}`);
      if (!rows.length) return q ? `The kitchen has no "${q}"${loc ? ` in the ${loc}` : ''}.` : days !== null ? `Nothing expires in the next ${days} days.` : 'The inventory is empty.';
      return rows.map((r) => {
        const amount = [r.quantity && r.quantity !== '0' ? r.quantity : null, r.unit].filter(Boolean).join(' ');
        const exp = r.expires ? (r.expires < today ? ` · expired ${r.expires}` : ` · use by ${r.expires}`) : '';
        return `- ${r.name}${amount ? `, ${amount}` : ''}${r.place ? ` (${r.place})` : ''}${exp}${r.always ? ' · always kept' : ''}`;
      }).join('\n');
    },
  },
  {
    name: 'kitchen_shopping_list',
    title: 'The KitchenHub shopping list',
    description: "What's still to buy, as KitchenHub shows it: typed items plus what this week's meals need that the kitchen doesn't have, in aisle order, with ids for ticking off or removing. Also what was bought today.",
    inputSchema: { type: 'object', properties: {} },
    async run(ctx) {
      const r = await kitchen(ctx, '/', undefined, 'GET');
      if (r.status !== 200) return { error: `KitchenHub didn't answer (${r.status}).` };
      const rows = r.body?.shopping || [];
      const todo = rows.filter((x) => !x.bought);
      const done = rows.filter((x) => x.bought);
      if (!rows.length) return 'The shopping list is empty.';
      const line = (x) => `- ${x.name}${x.qty ? `, ${x.qty}` : ''}${x.why ? ` (for ${x.why})` : ''} · ${x.section} · id ${x.id}`;
      return [`${todo.length} to buy:`, ...todo.map(line), ...(done.length ? ['', 'Already bought:', ...done.map(line)] : [])].join('\n');
    },
  },
  {
    name: 'kitchen_tick_shopping',
    title: 'Tick off or remove shopping items',
    description: 'Draft ticking items off the shopping list as bought (or putting them back), or removing typed items altogether. Ids from kitchen_shopping_list. A line that comes from a meal can be ticked off but not removed: change or remove the meal instead.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string', maxLength: 300 }, minItems: 1, maxItems: 60 },
        action: { type: 'string', enum: ['bought', 'unbought', 'remove'], default: 'bought' },
      },
      required: ['ids'],
    },
    async prepare(ctx, a) {
      const action = a.action || 'bought';
      const r = await kitchen(ctx, '/', undefined, 'GET');
      if (r.status !== 200) return { error: `KitchenHub didn't answer (${r.status}).` };
      const byId = new Map((r.body?.shopping || []).map((x) => [x.id, x]));
      const ids = [...new Set(listOf(a.ids))];
      const missing = ids.filter((id) => !byId.has(id));
      if (missing.length) return { error: `Not on the list now: ${missing.join(', ')}. Read kitchen_shopping_list again for the ids.` };
      if (action === 'remove') {
        const meal = ids.filter((id) => !id.startsWith('item:'));
        if (meal.length) return { error: `${meal.map((id) => byId.get(id).name).join(', ')} come${meal.length === 1 ? 's' : ''} from a meal: tick ${meal.length === 1 ? 'it' : 'them'} off, or change the meal.` };
      }
      const items = ids.map((id) => ({ id, name: byId.get(id).name }));
      const verb = { bought: 'Tick off as bought', unbought: 'Put back on the list', remove: 'Remove from the shopping list' }[action];
      return {
        plan: { kind: 'shopping-tick', action, items, label: `${items.length} shopping item${items.length > 1 ? 's' : ''}` },
        summary: `${verb}:\n${items.map((i) => `- ${i.name}`).join('\n')}`,
        warnings: [],
      };
    },
  },
];

/** Write a confirmed KitchenHub plan. `key` is the draft's own id, so a second commit adds nothing. */
export async function commitKitchen(ctx, plan, key) {
  if (plan.kind === 'recipe') {
    const r = await kitchen(ctx, '/recipes', { markdown: plan.markdown, imageUrl: plan.imageUrl, key });
    if (r.status !== 200) throw new Error(r.body?.error || `KitchenHub answered ${r.status}`);
    return r.body.created ? `Added "${r.body.name}" to KitchenHub's recipe library.` : `"${r.body.name}" was already added.`;
  }
  if (plan.kind === 'shopping') {
    const added = [];
    for (const [n, name] of plan.items.entries()) {
      const r = await kitchen(ctx, '/shopping', { name, key: `${key}${n}` });
      if (r.status !== 200) throw new Error(`Stopped at "${name}": ${r.body?.error || r.status}${added.length ? `. Added before it: ${added.join(', ')}` : ''}`);
      added.push(name);
    }
    return `Added to the shopping list: ${added.join(', ')}.`;
  }
  if (plan.kind === 'meal-add') {
    const r = await kitchen(ctx, '/meals', { ...plan.send, key });
    if (r.status !== 200) throw new Error(r.body?.error || `KitchenHub answered ${r.status}`);
    const m = r.body.meal;
    return `${r.body.created ? 'Planned' : 'Already planned'}: ${m.recipeName}, ${m.mealType} on ${m.date} (meal id ${m.id}).`;
  }
  if (plan.kind === 'meal-change') {
    const r = await kitchen(ctx, `/meals/${encodeURIComponent(plan.id)}`, plan.patch);
    if (r.status === 404) throw new Error('That meal is no longer on the plan');
    if (r.status !== 200) throw new Error(r.body?.error || `KitchenHub answered ${r.status}`);
    const b = plan.before;
    return `Changed ${plan.label}. To undo, change it back to ${b.mealType} on ${b.date}, serves ${b.servings}${b.status && b.status !== 'planned' ? `, ${b.status}` : ''}.`;
  }
  if (plan.kind === 'meal-remove') {
    const r = await kitchen(ctx, `/meals/${encodeURIComponent(plan.id)}`, undefined, 'DELETE');
    if (r.status !== 200) throw new Error(r.body?.error || `KitchenHub answered ${r.status}`);
    return r.body.removed ? `Removed ${plan.label} from the meal plan. To undo, plan it again.` : `${plan.label} was already off the plan.`;
  }
  if (plan.kind === 'shopping-tick') {
    const done = [];
    for (const it of plan.items) {
      const r = plan.action === 'remove'
        ? await kitchen(ctx, `/shopping/${encodeURIComponent(it.id)}`, undefined, 'DELETE')
        : await kitchen(ctx, `/shopping/${encodeURIComponent(it.id)}`, { bought: plan.action === 'bought' });
      // Already gone (bought and cleared, or removed) counts as done.
      if (r.status !== 200 && r.status !== 404) throw new Error(`Stopped at "${it.name}": ${r.body?.error || r.status}${done.length ? `. Done before it: ${done.join(', ')}` : ''}`);
      done.push(it.name);
    }
    const verb = { bought: 'Ticked off', unbought: 'Put back on the list', remove: 'Removed' }[plan.action];
    return `${verb}: ${done.join(', ')}.`;
  }
  throw new Error('Not a KitchenHub draft');
}
