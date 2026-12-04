-- Hive Notes (src/hive/Notes.jsx, netlify/lib/hiveNotes.mjs): a person's own
-- notes and checklists, in Hive (Google Keep has no API outside Workspace).
-- A checklist is lines like "- [ ] milk" and "- [x] eggs" in the body. Private
-- unless the person turns "Household can see this note" on for that note.
-- Same care as tasks.items: the schema is not exposed to the Data API, and
-- Hive's server reaches it as the person (hive_actor taking their claims).
create schema if not exists notes;
grant usage on schema notes to authenticated, service_role, hive_actor;

create table notes.items (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title      text not null default '' check (length(title) <= 200),
  body       text not null default '' check (length(body) <= 20000),
  labels     text[] not null default '{}' check (cardinality(labels) <= 12),
  pinned     boolean not null default false,
  archived   boolean not null default false,
  shared     boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (length(title) > 0 or length(body) > 0)
);
create index notes_items_user on notes.items (user_id, archived, pinned desc, updated_at desc);
alter table notes.items enable row level security;
create policy "my notes" on notes.items for all to authenticated
  using (user_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false)
  with check (user_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false);
grant select, insert, update, delete on notes.items to authenticated;
grant all on notes.items to service_role;
