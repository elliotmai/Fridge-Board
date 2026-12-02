-- Finances (src/hive/Finances.jsx, netlify/lib/finances.mjs): a personal app.
-- Its first section reads the person's own email accounts for subscriptions,
-- recurring charges and ways to save. Everything here is one person's own:
-- nobody else in the household, no household screen and no Hive Brain tool
-- reads it.
--
-- The schema is not exposed to Supabase's Data API. Hive's server reaches it
-- as the person (hive_actor taking their claims, netlify/lib/actions/person.mjs),
-- so row security decides exactly as if they asked themselves.
create schema if not exists money;
grant usage on schema money to authenticated, service_role;

-- accounts: each email account the person connected. The Google refresh
-- token is kept encrypted (AES-256-GCM, a key only Hive's server derives from
-- HIVE_SIGNING_KEY), so the row alone can't read anyone's mail.
create table money.accounts (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  provider     text not null default 'gmail' check (provider in ('gmail')),
  email        text not null check (length(email) between 3 and 320),
  token_cipher text not null check (length(token_cipher) <= 8000),
  -- ok: works; reconnect: Google stopped accepting the token.
  status       text not null default 'ok' check (status in ('ok', 'reconnect')),
  last_error   text check (length(last_error) <= 500),
  created_at   timestamptz not null default now(),
  unique (user_id, provider, email)
);
alter table money.accounts enable row level security;
create policy "my accounts" on money.accounts for all to authenticated
  using (user_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false)
  with check (user_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false);
grant select, insert, delete, update (token_cipher, status, last_error) on money.accounts to authenticated;
grant all on money.accounts to service_role;

-- scans: each read of the person's email, and what came of it. `result`
-- holds what was found (merchants, amounts, dates, short reasons), never an
-- email's text.
create table money.scans (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  status      text not null default 'running' check (status in ('running', 'done', 'failed')),
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  emails_read integer not null default 0,
  result      jsonb,
  error       text check (length(error) <= 500)
);
create index scans_mine on money.scans (user_id, started_at desc);
alter table money.scans enable row level security;
create policy "my scans" on money.scans for all to authenticated
  using (user_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false)
  with check (user_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false);
grant select, insert, delete, update (status, finished_at, emails_read, result, error) on money.scans to authenticated;
grant all on money.scans to service_role;

-- marks: what the person said about a finding, kept across scans: "I
-- canceled it", "Not a subscription", "Hide this idea". `key` names the
-- finding (a merchant or an idea, lowercased).
create table money.marks (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  key        text not null check (key ~ '^(sub|save):[a-z0-9 ._&+-]{1,120}$'),
  mark       text not null check (mark in ('canceled', 'not_recurring', 'hidden', 'keep')),
  marked_at  timestamptz not null default now(),
  primary key (user_id, key)
);
alter table money.marks enable row level security;
create policy "my marks" on money.marks for all to authenticated
  using (user_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false)
  with check (user_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false);
grant select, insert, delete, update (mark, marked_at) on money.marks to authenticated;
grant all on money.marks to service_role;

-- Who is due a weekly scan: people with a connected account whose last scan
-- is over a week old. Only Hive's server login calls it (hive_actor, before
-- it takes anyone's claims), and it hands back account ids' owners only.
create or replace function money.due_people()
returns setof uuid
language sql
security definer
set search_path = ''
as $$
  select a.user_id
  from money.accounts a
  where a.status = 'ok'
  group by a.user_id
  having coalesce((select max(s.started_at) from money.scans s where s.user_id = a.user_id), '-infinity') < now() - interval '7 days'
$$;
revoke all on function money.due_people() from public, anon, authenticated;
grant usage on schema money to hive_actor;
grant execute on function money.due_people() to hive_actor;

-- Old scans go after 90 days; the latest of each person's always stays.
select cron.schedule('money-scans-trim', '41 4 * * *',
  $$delete from money.scans s where s.started_at < now() - interval '90 days'
      and s.id <> (select id from money.scans l where l.user_id = s.user_id order by started_at desc limit 1)$$);
