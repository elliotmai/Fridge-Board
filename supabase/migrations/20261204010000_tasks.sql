-- Hive's own Tasks (src/hive/Tasks.jsx, netlify/lib/hiveTasks.mjs).
-- A task lives here and, when it belongs to a linked Google account
-- (google.accounts), is kept in step with Google Tasks both ways. A task with
-- no account is Hive-only. Same care as google.accounts: the schema is not
-- exposed to the Data API, and Hive's server reaches it as the person
-- (hive_actor taking their claims), so row security decides.
create schema if not exists tasks;
grant usage on schema tasks to authenticated, service_role, hive_actor;

create table tasks.items (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title       text not null check (length(title) between 1 and 500),
  notes       text not null default '' check (length(notes) <= 8000),
  due         date,
  done        boolean not null default false,
  done_at     timestamptz,
  -- A Hive-only task is private unless this is on. A task on a Google account follows that account's household switch.
  shared      boolean not null default false,
  account_id  uuid references google.accounts (id) on delete set null,
  list_id     text,
  google_id   text,
  -- When this row last matched Google. A row changed after this has a change waiting to go to Google.
  synced_at   timestamptz,
  -- Deleted in Hive; removed from Google on the next sync, then dropped.
  deleted     boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index tasks_items_google on tasks.items (account_id, google_id) where google_id is not null;
create index tasks_items_user on tasks.items (user_id, done, due);
alter table tasks.items enable row level security;
create policy "my tasks" on tasks.items for all to authenticated
  using (user_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false)
  with check (user_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false);
grant select, insert, update, delete on tasks.items to authenticated;
grant all on tasks.items to service_role;
