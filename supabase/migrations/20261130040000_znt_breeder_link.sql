-- ZNT: a breeder's link.
--
-- The breeder is not in the household. Today a device outside the household
-- gets into ZNT with the household's ZNT link and can then change anything in
-- the herd. A second link, the breeder's link, opens ZNT on the breeder's
-- view only, and the database holds that device to the breeder's jobs:
--
--   * reads the whole herd (to see who needs bred);
--   * logs heats and breedings, and takes back its own mistakes (deletes
--     heatEvents and breedings only);
--   * records feed bought or counted (purchases, with undo);
--   * marks a cow bred or in heat on the cow's own record (cattle insert and
--     update, never delete: an upsert needs both).
--
-- Nothing else: no owners, groups, steps, settings, calendar link or deletes
-- of cattle. Household members and full-link devices are unchanged.
--
-- Resetting the household's ZNT link no longer drops breeder devices, and
-- resetting the breeder's link drops only breeder devices.

create table if not exists znt.breeder_links (
  household_id uuid primary key references core.households(id) on delete cascade,
  key text not null unique,
  created_by uuid,
  created_at timestamptz not null default now()
);
alter table znt.breeder_links enable row level security;
-- No policies: read and written only through the functions below.

alter table znt.devices add column if not exists role text not null default 'full';
alter table znt.devices drop constraint if exists devices_role_check;
alter table znt.devices add constraint devices_role_check check (role in ('full', 'breeder'));

-- Full access: a household member, or a device that opened the household's ZNT link.
create or replace function znt.can_use(hid uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select core.is_member(hid)
      or exists (select 1 from znt.devices where user_id = auth.uid() and household_id = hid and role = 'full')
$$;

-- A device that opened the breeder's link.
create or replace function znt.is_breeder(hid uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from znt.devices where user_id = auth.uid() and household_id = hid and role = 'breeder')
     and not core.is_member(hid)
$$;

-- What this session may do: 'member', 'full', 'breeder', or null.
create or replace function znt.my_role()
returns text language sql stable security definer set search_path = '' as $$
  select case
    when core.my_household() is not null then 'member'
    else (select role from znt.devices where user_id = auth.uid())
  end
$$;

create or replace function znt.join_with_link(link_key text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare hid uuid; r text := 'full';
begin
  if auth.uid() is null then raise exception 'no session' using errcode = '42501'; end if;
  if length(link_key) < 40 then raise exception 'that ZNT link is not valid' using errcode = 'P0002'; end if;
  select household_id into hid from znt.links where key = link_key;
  if hid is null then
    select household_id into hid from znt.breeder_links where key = link_key;
    r := 'breeder';
  end if;
  if hid is null then raise exception 'that ZNT link is not valid' using errcode = 'P0002'; end if;
  if not core.is_member(hid) then
    insert into znt.devices (user_id, household_id, role) values (auth.uid(), hid, r)
      on conflict (user_id) do update set household_id = excluded.household_id, role = excluded.role, joined_at = now();
  end if;
  return hid;
end $$;

create or replace function znt.reset_link()
returns text language plpgsql security definer set search_path = '' as $$
declare hid uuid := core.my_household(); k text := znt.new_key();
begin
  if hid is null then raise exception 'only household members reset the ZNT link' using errcode = '42501'; end if;
  insert into znt.links (household_id, key, created_by) values (hid, k, auth.uid())
    on conflict (household_id) do update set key = excluded.key, created_by = excluded.created_by, created_at = now();
  delete from znt.devices where household_id = hid and role = 'full';
  return k;
end $$;

create or replace function znt.my_breeder_link()
returns text language plpgsql security definer set search_path = '' as $$
declare hid uuid := core.my_household(); k text;
begin
  if hid is null then raise exception 'only household members see the breeder''s link' using errcode = '42501'; end if;
  select key into k from znt.breeder_links where household_id = hid;
  if k is null then
    insert into znt.breeder_links (household_id, key, created_by) values (hid, znt.new_key(), auth.uid())
      on conflict (household_id) do nothing;
    select key into k from znt.breeder_links where household_id = hid;
  end if;
  return k;
end $$;

create or replace function znt.reset_breeder_link()
returns text language plpgsql security definer set search_path = '' as $$
declare hid uuid := core.my_household(); k text := znt.new_key();
begin
  if hid is null then raise exception 'only household members reset the breeder''s link' using errcode = '42501'; end if;
  insert into znt.breeder_links (household_id, key, created_by) values (hid, k, auth.uid())
    on conflict (household_id) do update set key = excluded.key, created_by = excluded.created_by, created_at = now();
  delete from znt.devices where household_id = hid and role = 'breeder';
  return k;
end $$;

-- The breeder's rows in docs. The household policy (znt.can_use) is unchanged
-- and now excludes breeder devices, so these are all a breeder device gets.
drop policy if exists "breeder reads the herd" on znt.docs;
create policy "breeder reads the herd" on znt.docs for select to authenticated
  using (znt.is_breeder(household_id));

drop policy if exists "breeder logs heats, breedings and feed" on znt.docs;
create policy "breeder logs heats, breedings and feed" on znt.docs for insert to authenticated
  with check (znt.is_breeder(household_id) and collection in ('heatEvents', 'breedings', 'purchases', 'cattle'));

drop policy if exists "breeder updates heats, breedings, feed and cows" on znt.docs;
create policy "breeder updates heats, breedings, feed and cows" on znt.docs for update to authenticated
  using (znt.is_breeder(household_id) and collection in ('heatEvents', 'breedings', 'purchases', 'cattle'))
  with check (znt.is_breeder(household_id) and collection in ('heatEvents', 'breedings', 'purchases', 'cattle'));

drop policy if exists "breeder takes back heats, breedings and feed" on znt.docs;
create policy "breeder takes back heats, breedings and feed" on znt.docs for delete to authenticated
  using (znt.is_breeder(household_id) and collection in ('heatEvents', 'breedings', 'purchases'));

revoke all on function znt.is_breeder(uuid) from public, anon;
revoke all on function znt.my_role() from public, anon;
revoke all on function znt.my_breeder_link() from public, anon;
revoke all on function znt.reset_breeder_link() from public, anon;
grant execute on function znt.is_breeder(uuid) to authenticated;
grant execute on function znt.my_role() to authenticated;
grant execute on function znt.my_breeder_link() to authenticated;
grant execute on function znt.reset_breeder_link() to authenticated;
