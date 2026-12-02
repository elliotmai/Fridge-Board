-- Usage: how people use the apps (screens, the path between them, taps,
-- scrolling, which fields get edited, where they stall), never what they type
-- or what's on screen. netlify/lib/usage.mjs cleans every event before it gets
-- here; the checks below are the last line.
--
-- Nobody reaches these tables from a browser. Only Hive's server (service
-- role) records and reads, through the core.usage_* functions, so the `usage`
-- schema doesn't need exposing to the API.
--
-- On for everyone by default (Eli, 2026-12-02). A person who turns it off in
-- Hive Account gets a row in usage.opt_out, and nothing of theirs is kept.
-- Raw events live 90 days, then fold into anonymous daily counts.

create schema if not exists usage;
revoke all on schema usage from public, anon, authenticated;
grant usage on schema usage to service_role;

create table usage.events (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id uuid references auth.users (id) on delete cascade,
  household_id uuid references core.households (id) on delete set null,
  app text not null check (app ~ '^[a-z0-9-]{1,32}$'),
  session text not null check (session ~ '^[A-Za-z0-9_-]{1,40}$'),
  device text check (device in ('phone', 'tablet', 'desktop', 'screen')),
  in_hive boolean not null default false,
  kind text not null check (kind in ('screen', 'tap', 'dead_tap', 'rage_tap', 'scroll', 'swipe', 'field', 'form', 'error', 'load', 'back')),
  screen text check (char_length(screen) <= 80),
  prev text check (char_length(prev) <= 80),
  target text check (char_length(target) <= 80),
  detail text check (detail ~ '^[a-z_]{1,20}$'),
  x real check (x between 0 and 100),
  y real check (y between 0 and 100),
  ms integer check (ms between 0 and 86400000),
  depth real check (depth between 0 and 100)
);
create index usage_events_household on usage.events (household_id, at desc);
create index usage_events_user on usage.events (user_id, at desc);
create index usage_events_app on usage.events (app, kind, at desc);

-- What's left after 90 days: counts per day, with nobody in them.
create table usage.daily (
  day date not null,
  household_id uuid not null default '00000000-0000-0000-0000-000000000000',
  app text not null,
  kind text not null,
  screen text not null default '',
  target text not null default '',
  detail text not null default '',
  n integer not null default 0,
  ms_total bigint not null default 0,
  primary key (day, household_id, app, kind, screen, target, detail)
);

create table usage.opt_out (
  user_id uuid primary key references auth.users (id) on delete cascade,
  at timestamptz not null default now()
);

revoke all on all tables in schema usage from public, anon, authenticated;
grant all on all tables in schema usage to service_role;

/* Record a batch. `rows` is a JSON array of events the server already cleaned. Skips people who turned it off. */
create function core.usage_record(rows jsonb) returns integer
language plpgsql set search_path = '' as $$
declare n integer;
begin
  insert into usage.events (at, user_id, household_id, app, session, device, in_hive, kind, screen, prev, target, detail, x, y, ms, depth)
  select coalesce(r.at, now()), r.user_id, r.household_id, r.app, r.session, r.device, coalesce(r.in_hive, false),
         r.kind, r.screen, r.prev, r.target, r.detail, r.x, r.y, r.ms, r.depth
  from jsonb_to_recordset(rows) as r (at timestamptz, user_id uuid, household_id uuid, app text, session text, device text,
       in_hive boolean, kind text, screen text, prev text, target text, detail text, x real, y real, ms integer, depth real)
  where r.user_id is null or not exists (select 1 from usage.opt_out o where o.user_id = r.user_id);
  get diagnostics n = row_count;
  return n;
end $$;

/* Is it on for this person? */
create function core.usage_is_on(uid uuid) returns boolean
language sql stable set search_path = '' as $$
  select not exists (select 1 from usage.opt_out where user_id = uid);
$$;

/* Turn it on or off for this person. Off also forgets what was kept. */
create function core.usage_set_on(uid uuid, on_ boolean) returns boolean
language plpgsql set search_path = '' as $$
begin
  if on_ then
    delete from usage.opt_out where user_id = uid;
  else
    insert into usage.opt_out (user_id) values (uid) on conflict (user_id) do nothing;
    delete from usage.events where user_id = uid;
  end if;
  return on_;
end $$;

/* Delete everything kept about this person. Returns how many events went. */
create function core.usage_forget(uid uuid) returns integer
language plpgsql set search_path = '' as $$
declare n integer;
begin
  delete from usage.events where user_id = uid;
  get diagnostics n = row_count;
  return n;
end $$;

/*
 * What Insights shows: one household, optionally one person and one app,
 * over the last `days` days. The server decides who may ask for what
 * (owners see the household, everyone else only themselves).
 */
create function core.usage_insights(hid uuid, uid uuid, app_ text, days integer) returns jsonb
language sql stable set search_path = '' as $$
  with e as (
    select * from usage.events
    where household_id = hid and (uid is null or user_id = uid) and (app_ is null or app = app_)
      and at >= now() - make_interval(days => greatest(1, least(days, 90)))
  ),
  older as (
    select * from usage.events
    where household_id = hid and (uid is null or user_id = uid) and (app_ is null or app = app_)
      and at < now() - make_interval(days => greatest(1, least(days, 90)))
  )
  select jsonb_build_object(
    'totals', (select jsonb_build_object('events', count(*), 'sessions', count(distinct session), 'people', count(distinct user_id),
                                         'screens', count(*) filter (where kind = 'screen'), 'taps', count(*) filter (where kind = 'tap')) from e),
    'apps', coalesce((select jsonb_agg(a order by a.sessions desc) from (
       select app, count(distinct session) as sessions, count(*) as events, count(distinct user_id) as people
       from e group by app) a), '[]'),
    'people', coalesce((select jsonb_agg(p order by p.events desc) from (
       select user_id, count(*) as events, count(distinct session) as sessions, max(at) as last
       from e where user_id is not null group by user_id) p), '[]'),
    'devices', coalesce((select jsonb_agg(d order by d.sessions desc) from (
       select coalesce(device, 'unknown') as device, count(distinct session) as sessions from e group by 1) d), '[]'),
    'screens', coalesce((select jsonb_agg(s order by s.views desc) from (
       select app, screen, count(*) as views, count(distinct user_id) as people, round(avg(ms))::int as avg_ms
       from e where kind = 'screen' and screen is not null group by app, screen order by views desc limit 20) s), '[]'),
    'taps', coalesce((select jsonb_agg(t order by t.n desc) from (
       select app, screen, target, count(*) as n, count(distinct user_id) as people
       from e where kind = 'tap' and target is not null group by app, screen, target order by n desc limit 25) t), '[]'),
    'paths', coalesce((select jsonb_agg(p order by p.n desc) from (
       select app, prev as "from", screen as "to", count(*) as n
       from e where kind = 'screen' and prev is not null and screen is not null and prev <> screen
       group by app, prev, screen order by n desc limit 20) p), '[]'),
    'faded', coalesce((select jsonb_agg(f order by f.before desc) from (
       select o.app, o.screen, o.target, count(*) as before
       from older o where o.kind = 'tap' and o.target is not null
         and not exists (select 1 from e where e.kind = 'tap' and e.app = o.app and e.target = o.target and e.screen is not distinct from o.screen)
       group by o.app, o.screen, o.target order by before desc limit 15) f), '[]'),
    'friction', coalesce((select jsonb_agg(f order by f.n desc) from (
       select app, kind, screen, target, detail, count(*) as n, count(distinct user_id) as people
       from e where kind in ('dead_tap', 'rage_tap', 'error', 'back') or (kind = 'form' and detail = 'abandoned')
       group by app, kind, screen, target, detail order by n desc limit 25) f), '[]'),
    'slow', coalesce((select jsonb_agg(s order by s.avg_ms desc) from (
       select app, screen, round(avg(ms))::int as avg_ms, count(*) as n
       from e where kind = 'load' and ms is not null group by app, screen having count(*) >= 2
       order by avg_ms desc limit 10) s), '[]'),
    'forms', coalesce((select jsonb_agg(f order by f.started desc) from (
       select app, screen, target, count(*) filter (where detail = 'submitted') as submitted,
              count(*) filter (where detail = 'abandoned') as abandoned, count(*) as started
       from e where kind = 'form' group by app, screen, target order by started desc limit 15) f), '[]'),
    'hours', coalesce((select jsonb_agg(h order by h.hour) from (
       select extract(hour from at at time zone 'America/Chicago')::int as hour, count(*) as n from e group by 1) h), '[]')
  );
$$;

/* Nightly: fold whole days past 90 into anonymous counts, then delete them. */
create function usage.rollup() returns integer
language plpgsql set search_path = '' as $$
declare cutoff timestamptz := date_trunc('day', now() - interval '90 days'); n integer;
begin
  insert into usage.daily (day, household_id, app, kind, screen, target, detail, n, ms_total)
  select (at at time zone 'UTC')::date, coalesce(household_id, '00000000-0000-0000-0000-000000000000'), app, kind,
         coalesce(screen, ''), coalesce(target, ''), coalesce(detail, ''), count(*), coalesce(sum(ms), 0)
  from usage.events where at < cutoff
  group by 1, 2, 3, 4, 5, 6, 7
  on conflict (day, household_id, app, kind, screen, target, detail)
  do update set n = usage.daily.n + excluded.n, ms_total = usage.daily.ms_total + excluded.ms_total;
  delete from usage.events where at < cutoff;
  get diagnostics n = row_count;
  return n;
end $$;

revoke execute on function core.usage_record(jsonb), core.usage_is_on(uuid), core.usage_set_on(uuid, boolean),
  core.usage_forget(uuid), core.usage_insights(uuid, uuid, text, integer), usage.rollup() from public, anon, authenticated;
grant execute on function core.usage_record(jsonb), core.usage_is_on(uuid), core.usage_set_on(uuid, boolean),
  core.usage_forget(uuid), core.usage_insights(uuid, uuid, text, integer), usage.rollup() to service_role;

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('usage-rollup', '17 9 * * *', 'select usage.rollup()');
  end if;
end $$;
