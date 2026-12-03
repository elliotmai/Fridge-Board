-- Linked Google accounts (src/hive/GoogleAccounts.jsx, netlify/lib/googleAccounts.mjs):
-- any number of a person's Google accounts for Calendar and Tasks. Each can be
-- shown to the household or kept private. Same shape and care as money.accounts:
-- the refresh token is AES-256-GCM sealed by Hive's server, the schema is not
-- exposed to the Data API, and Hive's server reaches it as the person
-- (hive_actor taking their claims), so row security decides.
create schema if not exists google;
grant usage on schema google to authenticated, service_role, hive_actor;

create table google.accounts (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  email           text not null check (length(email) between 3 and 320),
  token_cipher    text not null check (length(token_cipher) <= 8000),
  scopes          text[] not null default '{}',
  -- ok: works; reconnect: Google stopped accepting the token.
  status          text not null default 'ok' check (status in ('ok', 'reconnect')),
  last_error      text check (length(last_error) <= 500),
  -- Whether the rest of the household sees this account's calendar and tasks. Off until the person turns it on.
  share_household boolean not null default false,
  calendar_on     boolean not null default true,
  tasks_on        boolean not null default true,
  color           text not null default 'sky' check (color in ('sky', 'leaf', 'plum', 'coral', 'teal', 'rose', 'slate', 'clay')),
  -- The last time Google gave an access token for it: the daily keep-alive.
  last_ok_at      timestamptz,
  created_at      timestamptz not null default now(),
  unique (user_id, email)
);
alter table google.accounts enable row level security;
create policy "my google accounts" on google.accounts for all to authenticated
  using (user_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false)
  with check (user_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false);
grant select, insert, delete,
  update (token_cipher, scopes, status, last_error, share_household, calendar_on, tasks_on, color, last_ok_at) on google.accounts to authenticated;
grant all on google.accounts to service_role;

-- Every account that still works, for the daily keep-alive. Only Hive's server
-- login calls it (hive_actor, before it takes anyone's claims); it hands back
-- ids, never tokens.
create or replace function google.live_accounts()
returns table (id uuid, user_id uuid)
language sql
security definer
set search_path = ''
as $$
  select a.id, a.user_id from google.accounts a where a.status = 'ok' order by a.user_id, a.created_at
$$;
revoke all on function google.live_accounts() from public, anon, authenticated;
grant execute on function google.live_accounts() to hive_actor;
