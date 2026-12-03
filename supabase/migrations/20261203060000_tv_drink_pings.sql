/*
 * Hive TV's drink count updates within seconds of a drink being logged.
 *
 * A screen can't read drinks.tree (the old read rules keep each person's
 * drinks to themselves), so the TV used to ask /api/hive/tv every 5 minutes.
 * Now any write under users/<uid>/drinks sends an empty broadcast on the
 * private Realtime topic 'tv-drinks:<uid>'. Nothing about the drink goes out,
 * only "something changed"; the TV then asks /api/hive/tv for the count.
 *
 * Only <uid> themselves, or a screen <uid> paired, may listen on that topic.
 */

-- Transition tables allow only one event per trigger, so one trigger each.
create function drinks.tv_ping_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare u text;
begin
  for u in select distinct path[2] from new_rows
    where path[1] = 'users' and path[2] ~* '^[0-9a-f-]{36}$' and (cardinality(path) = 2 or path[3] = 'drinks')
  loop perform realtime.send('{}'::jsonb, 'drinks', 'tv-drinks:' || lower(u), true); end loop;
  return null;
exception when others then raise warning 'tv_ping: %', sqlerrm; return null;
end $$;

create function drinks.tv_ping_delete() returns trigger
language plpgsql security definer set search_path = '' as $$
declare u text;
begin
  for u in select distinct path[2] from old_rows
    where path[1] = 'users' and path[2] ~* '^[0-9a-f-]{36}$' and (cardinality(path) = 2 or path[3] = 'drinks')
  loop perform realtime.send('{}'::jsonb, 'drinks', 'tv-drinks:' || lower(u), true); end loop;
  return null;
exception when others then raise warning 'tv_ping: %', sqlerrm; return null;
end $$;

create function drinks.tv_ping_update() returns trigger
language plpgsql security definer set search_path = '' as $$
declare u text;
begin
  for u in select distinct path[2] from (select path from new_rows union all select path from old_rows) r
    where path[1] = 'users' and path[2] ~* '^[0-9a-f-]{36}$' and (cardinality(path) = 2 or path[3] = 'drinks')
  loop perform realtime.send('{}'::jsonb, 'drinks', 'tv-drinks:' || lower(u), true); end loop;
  return null;
exception when others then raise warning 'tv_ping: %', sqlerrm; return null;
end $$;

create trigger tv_ping_insert after insert on drinks.tree
  referencing new table as new_rows for each statement execute function drinks.tv_ping_insert();
create trigger tv_ping_update after update on drinks.tree
  referencing old table as old_rows new table as new_rows for each statement execute function drinks.tv_ping_update();
create trigger tv_ping_delete after delete on drinks.tree
  referencing old table as old_rows for each statement execute function drinks.tv_ping_delete();

/* May the signed-in user hear 'tv-drinks:<uid>'? Themselves, or a screen they paired. */
create function core.can_hear_drinks(topic text) returns boolean
language sql stable security definer set search_path = '' as $$
  select topic like 'tv-drinks:%' and (
    split_part(topic, ':', 2) = auth.uid()::text
    or exists (select 1 from core.screens s
               where s.user_id = auth.uid() and s.created_by::text = split_part(topic, ':', 2))
  );
$$;
revoke all on function core.can_hear_drinks(text) from public;
grant execute on function core.can_hear_drinks(text) to authenticated;

create policy "tv drink pings" on realtime.messages for select to authenticated
  using (extension = 'broadcast' and core.can_hear_drinks(realtime.topic()));
