-- Hive's chatbot: its tools act in the apps as the person asking.
--
-- The Hive Brain connector (netlify/lib/brainMcp.mjs) now has tools that read
-- and change the household's apps (netlify/lib/actions/). They never use the
-- service role to change anything. They log in as `hive_actor`, a login that
-- can do nothing on its own but become `authenticated`, and inside each
-- transaction take the person's role and claims the way Supabase's API does
-- (netlify/lib/actions/person.mjs). Row security and every app's own write
-- guard then decide, exactly as when the person uses the app.
--
-- The login has no password here. Set one in the SQL editor yourself (it must
-- not pass through a chat):
--   alter role hive_actor password '<a long random password>';
-- then put the pooler address on the Hive Netlify site as
-- HIVE_ACTOR_DATABASE_URL (user hive_actor.<project ref>, transaction mode,
-- port 6543).

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'hive_actor') then
    create role hive_actor login noinherit;
  end if;
end $$;
grant authenticated to hive_actor;
comment on role hive_actor is 'Hive chatbot tools: logs in only to act as authenticated with a person''s claims (Fridge-Board netlify/lib/actions/person.mjs)';

-- Drafts: every change the chatbot proposes waits here until the person
-- confirms it. A draft is confirmed once (committed_at is claimed atomically),
-- and keeps what it did, so the drafts are also the record of what the
-- chatbot changed and for whom.
create table brain.drafts (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  tool         text not null check (tool ~ '^[a-z_]{1,60}$'),
  plan         jsonb not null,
  summary      text not null check (length(summary) <= 8000),
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null default now() + interval '1 day',
  committed_at timestamptz,
  result       text check (length(result) <= 4000)
);
create index drafts_user on brain.drafts (user_id, created_at desc);

alter table brain.drafts enable row level security;
create policy "my drafts" on brain.drafts for all to authenticated
  using (user_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false)
  with check (user_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false);
grant select, insert, update (committed_at, result) on brain.drafts to authenticated;
grant all on brain.drafts to service_role;

-- Drafts nobody confirmed are gone a week after they lapse; done ones stay
-- as the record.
select cron.schedule('brain-drafts-lapse', '17 4 * * *',
  $$delete from brain.drafts where committed_at is null and expires_at < now() - interval '7 days'$$);
