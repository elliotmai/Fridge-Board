/*
 * The brain's screens (Brain app, Hive TV) update within a second.
 *
 * They used to listen to postgres_changes on brain.events, brain.nodes and
 * brain.messages. That checks every change against row-level security for
 * every listener, and Realtime was logging "Too many database timeouts", so
 * changes could take a while (the 30-second catch-up poll often won).
 *
 * Now writes send an empty broadcast instead (the same idea as
 * 20261203060000_tv_drink_pings.sql), and the screen fetches what changed
 * with its own sign-in, so row-level security still decides what it sees:
 *
 *   'brain:<household>'  event 'brain'     any change to events, nodes or
 *                                          knowledge touching the household
 *                                          (or one of its people)
 *   'brain-msg:<user>'   event 'messages'  a message to or from that person
 *
 * Only members of the household (people and its screens) may hear the first,
 * and only that person the second. Nothing about the change goes out.
 */

/* Ping every household in `hids`, and every household one of `people` is in. */
create function brain.ping_households(hids uuid[], people uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
declare h uuid;
begin
  for h in
    select distinct x from (
      select unnest(hids) as x
      union
      select m.household_id from core.household_members m where m.user_id = any(people)
    ) s where x is not null
  loop
    perform realtime.send('{}'::jsonb, 'brain', 'brain:' || h, true);
  end loop;
exception when others then
  raise warning 'brain ping: %', sqlerrm; -- never block a write over a screen ping
end $$;
revoke all on function brain.ping_households(uuid[], uuid[]) from public, anon, authenticated;

-- Every trigger names its rows `changed` (new rows, or old ones on delete).

create function brain.ping_events() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform brain.ping_households(
    (select array_agg(distinct n.household_id) from changed c join brain.nodes n on n.id in (c.node_id, c.to_node_id)),
    (select array_agg(distinct c.owner_id) from changed c));
  return null;
exception when others then raise warning 'brain ping: %', sqlerrm; return null;
end $$;

create function brain.ping_owned() returns trigger -- nodes and knowledge: both carry household_id and owner_id
language plpgsql security definer set search_path = '' as $$
begin
  perform brain.ping_households(
    (select array_agg(distinct c.household_id) from changed c),
    (select array_agg(distinct c.owner_id) from changed c));
  return null;
exception when others then raise warning 'brain ping: %', sqlerrm; return null;
end $$;

create function brain.ping_messages() returns trigger
language plpgsql security definer set search_path = '' as $$
declare u uuid;
begin
  for u in select distinct x from (select from_user as x from changed union select to_user from changed) s where x is not null loop
    perform realtime.send('{}'::jsonb, 'messages', 'brain-msg:' || u, true);
  end loop;
  return null;
exception when others then raise warning 'brain ping: %', sqlerrm; return null;
end $$;

create trigger ping_insert after insert on brain.events referencing new table as changed for each statement execute function brain.ping_events();
create trigger ping_update after update on brain.events referencing new table as changed for each statement execute function brain.ping_events();
create trigger ping_delete after delete on brain.events referencing old table as changed for each statement execute function brain.ping_events();

create trigger ping_insert after insert on brain.nodes referencing new table as changed for each statement execute function brain.ping_owned();
create trigger ping_update after update on brain.nodes referencing new table as changed for each statement execute function brain.ping_owned();
create trigger ping_delete after delete on brain.nodes referencing old table as changed for each statement execute function brain.ping_owned();

create trigger ping_insert after insert on brain.knowledge referencing new table as changed for each statement execute function brain.ping_owned();
create trigger ping_update after update on brain.knowledge referencing new table as changed for each statement execute function brain.ping_owned();
create trigger ping_delete after delete on brain.knowledge referencing old table as changed for each statement execute function brain.ping_owned();

create trigger ping_insert after insert on brain.messages referencing new table as changed for each statement execute function brain.ping_messages();
create trigger ping_update after update on brain.messages referencing new table as changed for each statement execute function brain.ping_messages();
create trigger ping_delete after delete on brain.messages referencing old table as changed for each statement execute function brain.ping_messages();

/* May the signed-in user hear `topic`? */
create function core.can_hear_brain(topic text) returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when topic ~ '^brain:[0-9a-f-]{36}$' then core.is_member(split_part(topic, ':', 2)::uuid)
    when topic ~ '^brain-msg:[0-9a-f-]{36}$' then split_part(topic, ':', 2) = auth.uid()::text
    else false
  end;
$$;
revoke all on function core.can_hear_brain(text) from public;
grant execute on function core.can_hear_brain(text) to authenticated;

create policy "brain pings" on realtime.messages for select to authenticated
  using (extension = 'broadcast' and core.can_hear_brain(realtime.topic()));
