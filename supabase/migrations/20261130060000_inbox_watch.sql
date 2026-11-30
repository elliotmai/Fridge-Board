-- Hive's inbox watcher (netlify/lib/inbox.mjs): order, receipt, flight and
-- hotel emails turned into drafts the person approves in Hive.
--
-- inbox_watch: who switched it on (Settings → Email), and since when. Only
-- the person sees or changes their own row; the watcher reads every enabled
-- row with the service role.
create table brain.inbox_watch (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  enabled     boolean not null default true,
  since       timestamptz not null default now(),
  last_run_at timestamptz,
  last_error  text check (length(last_error) <= 500),
  created_at  timestamptz not null default now()
);
alter table brain.inbox_watch enable row level security;
create policy "my inbox watch" on brain.inbox_watch for all to authenticated
  using (user_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false)
  with check (user_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false);
grant select, insert, update (enabled, since) on brain.inbox_watch to authenticated;
grant all on brain.inbox_watch to service_role;

-- inbox_seen: each email the watcher has read for a person, once, and what
-- came of it (the drafts it made, or why none). Written as the person.
create table brain.inbox_seen (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  message_id text not null check (message_id ~ '^[A-Za-z0-9_-]{1,100}$'),
  subject    text check (length(subject) <= 300),
  -- pending: a run has it now; failed: tried again on later runs, up to three tries.
  outcome    text not null check (outcome in ('pending', 'drafted', 'nothing', 'failed')),
  tries      smallint not null default 1,
  draft_ids  uuid[] not null default '{}',
  seen_at    timestamptz not null default now(),
  primary key (user_id, message_id)
);
alter table brain.inbox_seen enable row level security;
create policy "my inbox seen" on brain.inbox_seen for all to authenticated
  using (user_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false)
  with check (user_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false);
grant select, insert, delete, update (subject, outcome, tries, draft_ids, seen_at) on brain.inbox_seen to authenticated;
grant all on brain.inbox_seen to service_role;

-- Drafts made from an email: where they came from, so Hive can list them for
-- approval, and dismissing one without saving it.
alter table brain.drafts
  add column source text not null default 'chat' check (source in ('chat', 'inbox')),
  add column source_ref text check (length(source_ref) <= 100),
  add column dismissed_at timestamptz;
grant update (dismissed_at) on brain.drafts to authenticated;
create index drafts_pending_inbox on brain.drafts (user_id, created_at desc)
  where source = 'inbox' and committed_at is null and dismissed_at is null;

-- What was read stays 45 days (the watcher looks back ten at most), so an old
-- email is never drafted twice.
select cron.schedule('brain-inbox-seen-trim', '23 4 * * *',
  $$delete from brain.inbox_seen where seen_at < now() - interval '45 days'$$);
