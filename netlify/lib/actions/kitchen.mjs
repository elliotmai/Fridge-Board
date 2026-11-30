/*
 * KitchenHub through the chatbot: read a recipe page or a reel, add a recipe,
 * find recipes, add to the shopping list.
 *
 * Adding goes through KitchenHub's own board API as the person (a Hive pass),
 * so recipes are parsed and built by KitchenHub's import code, not a copy of
 * it (mykitchenhub netlify/lib/boardRecipes.mjs, docs/BOARD_API.md). Reading
 * the library is a plain query as the person (./person.mjs).
 */
import { clip, listOf } from './util.mjs';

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

/** POST to KitchenHub's board API as the person: { status, body }. */
async function kitchen(ctx, path, body) {
  const res = await ctx.fetchApp('kitchenhub', path, { method: 'POST', body });
  return res;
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
  throw new Error('Not a KitchenHub draft');
}
