-- Hive Brain connector: claude.ai chats (web, desktop, phone) report to the
-- brain and read it back, through Hive's MCP server at /api/brain/mcp
-- (netlify/functions/brain-mcp.mjs).
--
-- The connector holds no key of its own. When the person connects it, they
-- type their brain key once on Hive's own page; the connector is then given a
-- sealed token carrying only the key's SHA-256. Every call comes back here
-- with that hash, so revoking the key in Hive (Account, Brain keys) cuts the
-- connector off at once, as it does every other reporter.
--
-- Until now a brain key could only add. These let it also read what its
-- person may already see in Hive, by the same rules (brain.can_see and the
-- tables' select policies), and nothing more. Only the server can call them.

/*
 * The person a brain key belongs to, or an error. For the rest of the
 * transaction it also acts as them, so the access helpers (brain.can_see,
 * core.is_member, which ask auth.uid()) answer for that person.
 */
create function brain.key_user(key_hash text) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid;
begin
  select t.user_id into me from core.api_tokens t
  where t.hash = key_hash and t.app = 'brain' and t.revoked_at is null;
  if me is null then
    raise exception 'unknown or revoked brain key' using errcode = 'insufficient_privilege';
  end if;
  update core.api_tokens set last_used_at = now() where hash = key_hash;
  perform set_config('request.jwt.claim.sub', me::text, true);
  return me;
end $$;

/* May the key's person see this fact? The rule on brain.knowledge, for them. */
create function brain.key_sees_fact(me uuid, k brain.knowledge) returns boolean
language sql stable security definer set search_path = '' as $$
  select k.owner_id = me
      or (k.visibility = 'household' and k.household_id is not null and core.is_member(k.household_id)
          and (k.node_id is null or brain.can_see(k.node_id)))
$$;

/*
 * Search what the brain knows, as the key's person: current facts first,
 * then disputed ones; superseded ones never. No words: the newest facts.
 * Bodies are cut to 600 characters; brain.key_read gives a whole one.
 */
create function brain.key_search(key_hash text, q text default null, max_rows integer default 10)
returns table (id uuid, subject text, title text, body text, status text, source_url text,
               about text, verified_at timestamptz, stale boolean)
language plpgsql volatile security definer set search_path = '' as $$
declare
  me  uuid := brain.key_user(key_hash);
  tsq tsquery := case when nullif(btrim(q), '') is not null then websearch_to_tsquery('english', q) end;
  n   integer := least(greatest(coalesce(max_rows, 10), 1), 50);
begin
  return query
  select k.id, k.subject, k.title, left(k.body, 600), k.status, k.source_url,
         (select x.title from brain.nodes x where x.id = k.node_id),
         k.verified_at, k.verified_at < now() - interval '30 days'
  from brain.knowledge k
  where k.status <> 'superseded'
    and (tsq is null or k.search @@ tsq)
    and brain.key_sees_fact(me, k)
  order by (k.status = 'current') desc,
           case when tsq is null then 0 else ts_rank(k.search, tsq) end desc,
           k.verified_at desc
  limit n;
end $$;

/* One fact in full, with what it replaced, as the key's person. Nothing if they may not see it. */
create function brain.key_read(key_hash text, fact uuid)
returns table (id uuid, subject text, title text, body text, status text, source_url text,
               about text, verified_at timestamptz, created_at timestamptz,
               superseded_by uuid, replaces jsonb)
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := brain.key_user(key_hash);
begin
  return query
  select k.id, k.subject, k.title, k.body, k.status, k.source_url,
         (select x.title from brain.nodes x where x.id = k.node_id),
         k.verified_at, k.created_at, k.superseded_by,
         coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'title', o.title, 'created_at', o.created_at)
                                    order by o.created_at desc)
                   from brain.knowledge o where o.superseded_by = k.id and brain.key_sees_fact(me, o)), '[]')
  from brain.knowledge k
  where k.id = fact and brain.key_sees_fact(me, k);
end $$;

/*
 * What has been happening, newest first, as the key's person: the rule on
 * brain.events (their own private events included). `about` narrows it to
 * things whose name, or whose planet's name, contains those words.
 */
create function brain.key_activity(key_hash text, about text default null, max_rows integer default 20)
returns table (at timestamptz, type text, summary text, next_owner text, next_line text,
               who text, who_kind text, status text, planet text, touches text)
language plpgsql volatile security definer set search_path = '' as $$
declare
  me  uuid := brain.key_user(key_hash);
  pat text := case when nullif(btrim(about), '') is not null
                then '%' || replace(replace(replace(btrim(about), '\', '\\'), '%', '\%'), '_', '\_') || '%' end;
  n   integer := least(greatest(coalesce(max_rows, 20), 1), 100);
begin
  return query
  select e.at, e.type, e.summary, e.next_owner, e.next_line,
         nd.title, nd.kind, nd.status, p.title, t.title
  from brain.events e
  join brain.nodes nd on nd.id = e.node_id
  left join brain.nodes p on p.id = nd.parent_id
  left join brain.nodes t on t.id = e.to_node_id
  where (not e.private or e.owner_id = me)
    and brain.can_see(e.node_id)
    and (e.to_node_id is null or brain.can_see(e.to_node_id))
    and (pat is null or nd.title ilike pat or nd.key ilike pat
         or p.title ilike pat or p.key ilike pat or t.title ilike pat)
  order by e.at desc
  limit n;
end $$;

revoke execute on function brain.key_user(text), brain.key_sees_fact(uuid, brain.knowledge),
  brain.key_search(text, text, integer), brain.key_read(text, uuid),
  brain.key_activity(text, text, integer) from public, anon, authenticated;
grant execute on function brain.key_user(text), brain.key_sees_fact(uuid, brain.knowledge),
  brain.key_search(text, text, integer), brain.key_read(text, uuid),
  brain.key_activity(text, text, integer) to service_role;
