-- Hive Brain messages: one household member's Claude writing to another's.
--
-- A message goes to a person, not to a session: "tell Nate's Claude the
-- fence quote came in". It waits in their Needs you in Hive, and their
-- Claude reads it at the start of its next conversation or session (the
-- connector's inbox tool, and the Claude Code hooks), and can answer it.
--
-- Only the two people on a message can see it: not the rest of the
-- household, and no one outside it. Messages are sent only through the
-- functions here, which check both are in the same household.

create table brain.messages (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references core.households (id) on delete cascade,
  from_user    uuid not null references auth.users (id) on delete cascade,
  to_user      uuid not null references auth.users (id) on delete cascade,
  from_node    uuid references brain.nodes (id) on delete set null,
  reply_to     uuid references brain.messages (id) on delete set null,
  body         text not null check (length(body) between 1 and 4000),
  created_at   timestamptz not null default now(),
  read_at      timestamptz,
  check (from_user <> to_user)
);
create index messages_inbox on brain.messages (to_user, created_at desc);
create index messages_sent on brain.messages (from_user, created_at desc);

alter table brain.messages enable row level security;
create policy "my messages" on brain.messages for select
  using (from_user = auth.uid() or to_user = auth.uid());
create policy "delete my messages" on brain.messages for delete
  using (from_user = auth.uid() or to_user = auth.uid());
grant select, delete on brain.messages to authenticated;
grant all on brain.messages to service_role;

/* Like brain.clip, but keeps line breaks. */
create function brain.clip_lines(t text, n integer) returns text
language sql immutable set search_path = '' as $$
  select nullif(left(btrim(array_to_string(array(
    select brain.redact(l) from unnest(string_to_array(t, E'\n')) with ordinality as x(l, i) order by i
  ), E'\n')), n), '')
$$;

/* A person's name for messages: their display name, else "a housemate". */
create function brain.person_name(uid uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(nullif(btrim(p.display_name), ''), 'a housemate') from core.profiles p where p.id = uid
$$;

/* The household a person messages from (their first, as brain.report uses). */
create function brain.home_of(me uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select m.household_id from core.household_members m
  where m.user_id = me and m.role <> 'screen' order by m.joined_at limit 1
$$;

/* Everyone else a person can message: (user_id, name). */
create function brain.mates(me uuid) returns table (user_id uuid, name text)
language sql stable security definer set search_path = '' as $$
  select m.user_id, brain.person_name(m.user_id)
  from core.household_members m
  where m.household_id = brain.home_of(me) and m.role <> 'screen' and m.user_id <> me
  order by 2
$$;

/*
 * Send one message as `me`. `who` is a housemate's name (full, or first
 * name); a reply may leave it out and goes back to whoever wrote the message
 * it answers. The Brain app passes `to_id` instead, so two people with one
 * name still work. Returns { id, to }.
 */
create function brain.send(me uuid, who text, body text, reply uuid, from_key text, to_id uuid default null)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  hid    uuid := brain.home_of(me);
  target uuid;
  hits   integer;
  names  text;
  nid    uuid;
  txt    text := brain.clip_lines(body, 4000);
  mid    uuid;
begin
  if hid is null then
    raise exception 'You are not in a household, so there is no one to message' using errcode = 'invalid_parameter_value';
  end if;
  if txt is null then
    raise exception 'A message needs a body' using errcode = 'invalid_parameter_value';
  end if;
  if reply is not null then
    select case when m.from_user = me then m.to_user else m.from_user end into target
    from brain.messages m where m.id = reply and (m.from_user = me or m.to_user = me);
    if target is null then
      raise exception 'No message with that id to reply to' using errcode = 'invalid_parameter_value';
    end if;
  end if;
  if to_id is not null then
    select x.user_id into target from brain.mates(me) x where x.user_id = to_id;
    if target is null then
      raise exception 'They are not in your household' using errcode = 'invalid_parameter_value';
    end if;
  elsif nullif(btrim(who), '') is not null then
    select count(*), min(x.user_id::text)::uuid into hits, target from brain.mates(me) x
    where lower(x.name) = lower(btrim(who)) or lower(split_part(x.name, ' ', 1)) = lower(btrim(who));
    if hits <> 1 then
      select string_agg(x.name, ', ') into names from brain.mates(me) x;
      raise exception '%', case when hits = 0 then format('No housemate called %s. You can message: %s', btrim(who), coalesce(names, 'no one yet'))
                                else format('More than one housemate is called %s. Use their full name: %s', btrim(who), names) end
        using errcode = 'invalid_parameter_value';
    end if;
  end if;
  if target is null then
    raise exception 'Say who the message is for' using errcode = 'invalid_parameter_value';
  end if;
  if nullif(btrim(from_key), '') is not null then
    select n.id into nid from brain.nodes n where n.key = left(btrim(from_key), 300) and n.owner_id = me limit 1;
  end if;
  insert into brain.messages (household_id, from_user, to_user, from_node, reply_to, body)
  values (hid, me, target, nid, reply, txt) returning id into mid;
  return jsonb_build_object('id', mid, 'to', brain.person_name(target));
end $$;

/* Messages to `me` (unread only unless `all_too`), newest first, then marked read. */
create function brain.inbox_of(me uuid, all_too boolean, max_rows integer)
returns table (id uuid, at timestamptz, from_name text, body text, reply_to uuid, from_chat text, read_at timestamptz)
language plpgsql volatile security definer set search_path = '' as $$
begin
  return query
  with picked as (
    select m.* from brain.messages m
    where m.to_user = me and (coalesce(all_too, false) or m.read_at is null)
    order by m.created_at desc
    limit least(greatest(coalesce(max_rows, 20), 1), 100)
  ), marked as (
    update brain.messages u set read_at = now()
    from picked where u.id = picked.id and u.read_at is null
    returning u.id
  )
  select p.id, p.created_at, brain.person_name(p.from_user), p.body, p.reply_to,
         (select n.title from brain.nodes n where n.id = p.from_node), p.read_at
  from picked p order by p.created_at desc;
end $$;

-- For brain keys (the connector, hooks and muster, through the server).
create function brain.key_send(key_hash text, p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  return brain.send(brain.key_user(key_hash), p ->> 'to', p ->> 'body',
                    case when (p ->> 'reply_to') ~* '^[0-9a-f-]{36}$' then (p ->> 'reply_to')::uuid end,
                    p ->> 'from');
end $$;

create function brain.key_inbox(key_hash text, all_too boolean default false, max_rows integer default 20)
returns table (id uuid, at timestamptz, from_name text, body text, reply_to uuid, from_chat text, read_at timestamptz)
language sql volatile security definer set search_path = '' as $$
  select * from brain.inbox_of(brain.key_user(key_hash), all_too, max_rows)
$$;

create function brain.key_mates(key_hash text) returns table (name text)
language sql volatile security definer set search_path = '' as $$
  select x.name from brain.mates(brain.key_user(key_hash)) x
$$;

-- For people signed in to Hive (the Brain app).
create function brain.message(who uuid, body text, reply uuid default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = 'insufficient_privilege'; end if;
  return brain.send(auth.uid(), null, body, reply, null, who);
end $$;

create function brain.housemates() returns table (user_id uuid, name text)
language sql stable security definer set search_path = '' as $$
  select * from brain.mates(auth.uid())
$$;

create function brain.mark_read(ids uuid[]) returns void
language sql volatile security definer set search_path = '' as $$
  update brain.messages set read_at = now()
  where id = any(ids) and to_user = auth.uid() and read_at is null
$$;

revoke execute on function brain.clip_lines(text, integer), brain.person_name(uuid), brain.home_of(uuid),
  brain.mates(uuid), brain.send(uuid, text, text, uuid, text, uuid), brain.inbox_of(uuid, boolean, integer),
  brain.key_send(text, jsonb), brain.key_inbox(text, boolean, integer), brain.key_mates(text),
  brain.message(uuid, text, uuid), brain.housemates(), brain.mark_read(uuid[])
  from public, anon, authenticated;
grant execute on function brain.key_send(text, jsonb), brain.key_inbox(text, boolean, integer),
  brain.key_mates(text) to service_role;
grant execute on function brain.message(uuid, text, uuid), brain.housemates(), brain.mark_read(uuid[])
  to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table brain.messages;
  end if;
end $$;
