-- Claude's workshop: the side projects and ideas Claude works on between asks.
--
-- Claude sessions post and update entries through the Hive Brain connector
-- (workshop_post, workshop_list; netlify/lib/brainMcp.mjs). The household
-- sees them in the Workshop tool and on the Hive TV, and answers each one
-- with a tap: like, not interested, or promote to a real project. Nothing
-- here is a person's own data, so it is shared with the whole household
-- (screens included), like the rest of the brain.
--
-- It lives in the brain schema, which Hive already exposes, so the screens
-- read it with their own sign-in and row-level security decides. Changes ping
-- 'brain:<household>' like every other brain table, so the TV updates at once.

create table brain.workshop (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references core.households (id) on delete cascade,
  -- Whose brain key posted it (also what the shared ping trigger reads).
  owner_id     uuid not null references auth.users (id) on delete cascade,
  -- The poster's stable name for the idea, so posting it again updates it
  -- instead of adding a twin: a retry is safe.
  key          text not null check (key ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
  title        text not null check (char_length(title) between 1 and 120),
  pitch        text not null default '' check (char_length(pitch) <= 400),
  status       text not null default 'brainstorming' check (status in ('brainstorming', 'prototyping', 'parked', 'shipped')),
  -- A project thread, artifact, PR or page about it.
  link         text check (link is null or (link ~ '^https://[^ ]+$' and char_length(link) <= 400)),
  -- Who is working on it (a thread name), for the card.
  by_whom      text check (char_length(by_whom) <= 80),
  -- The household's answer, or none yet.
  reaction     text check (reaction in ('like', 'not_interested', 'promote')),
  reacted_by   uuid references auth.users (id) on delete set null,
  reacted_at   timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (household_id, key)
);
create index workshop_household on brain.workshop (household_id, updated_at desc);

alter table brain.workshop enable row level security;
create policy "see my household's workshop" on brain.workshop for select to authenticated
  using (core.is_member(household_id));
grant select on brain.workshop to authenticated;
grant all on brain.workshop to service_role;

create trigger ping_insert after insert on brain.workshop referencing new table as changed for each statement execute function brain.ping_owned();
create trigger ping_update after update on brain.workshop referencing new table as changed for each statement execute function brain.ping_owned();
create trigger ping_delete after delete on brain.workshop referencing old table as changed for each statement execute function brain.ping_owned();

/*
 * Answer an idea: like, not_interested, promote, or null to take the answer
 * back. A screen (the TV) only looks. Returns the stored answer.
 */
create function brain.workshop_react(wid uuid, answer text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := auth.uid(); hid uuid;
begin
  if me is null then raise exception 'sign in first' using errcode = 'insufficient_privilege'; end if;
  if answer is not null and answer not in ('like', 'not_interested', 'promote') then
    raise exception 'answer must be like, not_interested or promote' using errcode = 'invalid_parameter_value';
  end if;
  select w.household_id into hid from brain.workshop w where w.id = wid;
  if hid is null or not exists (
    select 1 from core.household_members m where m.household_id = hid and m.user_id = me and m.role <> 'screen'
  ) then
    raise exception 'not your household''s idea' using errcode = 'insufficient_privilege';
  end if;
  update brain.workshop
     set reaction = answer, reacted_by = case when answer is null then null else me end,
         reacted_at = case when answer is null then null else now() end, updated_at = now()
   where id = wid;
  return answer;
end $$;

/*
 * Post or update an idea, as the key's person (the connector's workshop_post).
 * Keyed by `key`: the same key updates that idea, so a retry changes nothing.
 * Fields left out keep what they had; the household's answer is never touched
 * here. Returns { id, key, created, saved } where saved is false when nothing
 * changed.
 *
 *   p = { "key": "tv-night-mode", "title": "...", "pitch": "...",
 *         "status": "brainstorming" | "prototyping" | "parked" | "shipped",
 *         "link": "https://...", "by": "Show Claude's side projects" }
 */
create function brain.key_workshop_post(key_hash text, p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  me   uuid := brain.key_user(key_hash);
  hid  uuid := brain.home_of(me);
  k    text := lower(btrim(coalesce(p ->> 'key', '')));
  ttl  text := nullif(btrim(coalesce(p ->> 'title', '')), '');
  st   text := nullif(p ->> 'status', '');
  row_ brain.workshop;
  was  brain.workshop;
begin
  if hid is null then raise exception 'join a household first' using errcode = 'invalid_parameter_value'; end if;
  if k !~ '^[a-z0-9][a-z0-9._-]{0,79}$' then
    raise exception 'key must be short lowercase words, like tv-night-mode' using errcode = 'invalid_parameter_value';
  end if;
  if st is not null and st not in ('brainstorming', 'prototyping', 'parked', 'shipped') then
    raise exception 'status must be brainstorming, prototyping, parked or shipped' using errcode = 'invalid_parameter_value';
  end if;
  if p ? 'link' and nullif(p ->> 'link', '') is not null and (p ->> 'link') !~ '^https://[^ ]+$' then
    raise exception 'link must be an https address' using errcode = 'invalid_parameter_value';
  end if;

  select * into was from brain.workshop w where w.household_id = hid and w.key = k;
  if was.id is null then
    if ttl is null then raise exception 'a new idea needs a title' using errcode = 'invalid_parameter_value'; end if;
    insert into brain.workshop (household_id, owner_id, key, title, pitch, status, link, by_whom)
    values (hid, me, k, left(ttl, 120), left(coalesce(p ->> 'pitch', ''), 400), coalesce(st, 'brainstorming'),
            nullif(p ->> 'link', ''), left(nullif(btrim(coalesce(p ->> 'by', '')), ''), 80))
    returning * into row_;
    return jsonb_build_object('id', row_.id, 'key', k, 'created', true, 'saved', true);
  end if;

  update brain.workshop w set
    title = coalesce(left(ttl, 120), w.title),
    pitch = case when p ? 'pitch' then left(coalesce(p ->> 'pitch', ''), 400) else w.pitch end,
    status = coalesce(st, w.status),
    link = case when p ? 'link' then nullif(p ->> 'link', '') else w.link end,
    by_whom = case when p ? 'by' then left(nullif(btrim(coalesce(p ->> 'by', '')), ''), 80) else w.by_whom end
  where w.id = was.id
    and (w.title, w.pitch, w.status, w.link, w.by_whom) is distinct from (
      coalesce(left(ttl, 120), w.title),
      case when p ? 'pitch' then left(coalesce(p ->> 'pitch', ''), 400) else w.pitch end,
      coalesce(st, w.status),
      case when p ? 'link' then nullif(p ->> 'link', '') else w.link end,
      case when p ? 'by' then left(nullif(btrim(coalesce(p ->> 'by', '')), ''), 80) else w.by_whom end)
  returning * into row_;
  if row_.id is null then
    return jsonb_build_object('id', was.id, 'key', k, 'created', false, 'saved', false);
  end if;
  update brain.workshop set updated_at = now() where id = was.id;
  return jsonb_build_object('id', was.id, 'key', k, 'created', false, 'saved', true);
end $$;

/* The household's ideas, newest change first, for the key's person (the connector's workshop_list). */
create function brain.key_workshop(key_hash text, max_rows integer default 40)
returns table (id uuid, key text, title text, pitch text, status text, link text, by_whom text,
               reaction text, reacted_at timestamptz, created_at timestamptz, updated_at timestamptz)
language plpgsql volatile security definer set search_path = '' as $$
declare
  me  uuid := brain.key_user(key_hash);
  hid uuid := brain.home_of(me);
begin
  return query
  select w.id, w.key, w.title, w.pitch, w.status, w.link, w.by_whom, w.reaction, w.reacted_at, w.created_at, w.updated_at
  from brain.workshop w
  where w.household_id = hid
  order by w.updated_at desc
  limit least(greatest(coalesce(max_rows, 40), 1), 100);
end $$;

revoke execute on function brain.workshop_react(uuid, text), brain.key_workshop_post(text, jsonb),
  brain.key_workshop(text, integer) from public, anon, authenticated;
grant execute on function brain.workshop_react(uuid, text) to authenticated;
grant execute on function brain.key_workshop_post(text, jsonb), brain.key_workshop(text, integer) to service_role;

/*
 * One tap pauses Claude's daily wake-ups (the scheduled run that fills the
 * Workshop). The run reads this first (workshop_list says PAUSED) and stops
 * at once when it is on. One row per household.
 */
create table brain.workshop_state (
  household_id uuid primary key references core.households (id) on delete cascade,
  owner_id     uuid not null references auth.users (id) on delete cascade,
  paused       boolean not null default false,
  updated_at   timestamptz not null default now()
);
alter table brain.workshop_state enable row level security;
create policy "see my household's workshop state" on brain.workshop_state for select to authenticated
  using (core.is_member(household_id));
grant select on brain.workshop_state to authenticated;
grant all on brain.workshop_state to service_role;
create trigger ping_insert after insert on brain.workshop_state referencing new table as changed for each statement execute function brain.ping_owned();
create trigger ping_update after update on brain.workshop_state referencing new table as changed for each statement execute function brain.ping_owned();

/* Pause (true) or resume (false) the wake-ups, for the signed-in person's household. A screen only looks. */
create function brain.workshop_pause(on_ boolean) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := auth.uid(); hid uuid := brain.home_of(auth.uid());
begin
  if me is null or hid is null then raise exception 'sign in first' using errcode = 'insufficient_privilege'; end if;
  insert into brain.workshop_state (household_id, owner_id, paused) values (hid, me, coalesce(on_, false))
  on conflict (household_id) do update set paused = coalesce(on_, false), owner_id = me, updated_at = now();
  return coalesce(on_, false);
end $$;

/* Are the wake-ups paused, for the key's household (the connector's workshop_list reads it). */
create function brain.key_workshop_paused(key_hash text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := brain.key_user(key_hash);
begin
  return coalesce((select s.paused from brain.workshop_state s where s.household_id = brain.home_of(me)), false);
end $$;

revoke execute on function brain.workshop_pause(boolean), brain.key_workshop_paused(text) from public, anon, authenticated;
grant execute on function brain.workshop_pause(boolean) to authenticated;
grant execute on function brain.key_workshop_paused(text) to service_role;
