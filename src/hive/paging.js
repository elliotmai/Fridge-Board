const must = ({ data, error }) => { if (error) throw error; return data; };

/* The server hands back at most PAGE rows a request: read on until a page comes back short. */
const PAGE = 1000;
export async function pages(make, max = 5) {
  const out = [];
  for (let i = 0; i < max; i++) {
    const rows = must(await make().range(i * PAGE, i * PAGE + PAGE - 1));
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}

/**
 * Events, newest first, a page at a time by position ("older than the last row
 * of the page before") rather than by OFFSET: every row an offset skips is still
 * checked against row-level security, so each later page cost more than the last.
 * `filtered()` builds the filtered query; ordering and paging are added here.
 */
export async function eventPages(filtered, max = 5) {
  const out = [];
  let last = null;
  let byOffset = false; // if the position filter is ever refused, fall back to OFFSET paging
  for (let i = 0; i < max; i++) {
    let q = filtered();
    if (last && !byOffset) q = q.or(`at.lt.${last.at},and(at.eq.${last.at},id.lt.${last.id})`);
    q = q.order('at', { ascending: false }).order('id', { ascending: false });
    let res = await (byOffset ? q.range(i * PAGE, i * PAGE + PAGE - 1) : q.limit(PAGE));
    if (res.error && last && !byOffset) {
      byOffset = true;
      res = await filtered().order('at', { ascending: false }).order('id', { ascending: false }).range(i * PAGE, i * PAGE + PAGE - 1);
    }
    const rows = must(res);
    out.push(...rows);
    if (rows.length < PAGE) break;
    last = rows[rows.length - 1];
  }
  return out;
}

