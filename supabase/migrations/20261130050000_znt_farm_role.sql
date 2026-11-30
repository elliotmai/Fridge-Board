-- GalaxyFarm's link to ZNT: the cattle feed chore.
--
-- GalaxyFarm's server logs in as znt_farm to
--   * read the herd: cattle, owners (groups) and breeding groups (sessions),
--     to count the adult head in the pasture at 5 lb a head;
--   * read its own link settings (settings doc 'galaxyfarm': which pasture
--     zone, which feed type, morning or evening) and save them;
--   * record a feeding when the feed chore is ticked, and take it back when
--     it is unticked: cubesRecords rows whose id starts 'gf-' and no others;
--   * read cubes bought and fed, to show bags on hand.
-- One household only, nothing else in znt, and nothing outside znt. Its
-- password is set separately, out of migration history.

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'znt_farm') then
    create role znt_farm login noinherit nocreatedb nocreaterole nobypassrls connection limit 5;
  end if;
end $$;

grant usage on schema znt to znt_farm;
grant select, insert, update, delete on znt.docs to znt_farm;
alter role znt_farm set statement_timeout = '10s';
alter role znt_farm set search_path = znt;

drop policy if exists "galaxyfarm reads the herd and feed" on znt.docs;
create policy "galaxyfarm reads the herd and feed" on znt.docs for select to znt_farm
  using (household_id = 'd990fc59-33aa-4ccd-8325-cecfe9b30782'
         and collection in ('cattle', 'groups', 'sessions', 'cubesRecords', 'purchases', 'settings'));

drop policy if exists "galaxyfarm records feedings" on znt.docs;
create policy "galaxyfarm records feedings" on znt.docs for insert to znt_farm
  with check (household_id = 'd990fc59-33aa-4ccd-8325-cecfe9b30782'
              and ((collection = 'cubesRecords' and id like 'gf-%')
                   or (collection = 'settings' and id = 'galaxyfarm')));

drop policy if exists "galaxyfarm corrects feedings" on znt.docs;
create policy "galaxyfarm corrects feedings" on znt.docs for update to znt_farm
  using (household_id = 'd990fc59-33aa-4ccd-8325-cecfe9b30782'
         and ((collection = 'cubesRecords' and id like 'gf-%')
              or (collection = 'settings' and id = 'galaxyfarm')))
  with check (household_id = 'd990fc59-33aa-4ccd-8325-cecfe9b30782'
              and ((collection = 'cubesRecords' and id like 'gf-%')
                   or (collection = 'settings' and id = 'galaxyfarm')));

drop policy if exists "galaxyfarm takes back feedings" on znt.docs;
create policy "galaxyfarm takes back feedings" on znt.docs for delete to znt_farm
  using (household_id = 'd990fc59-33aa-4ccd-8325-cecfe9b30782'
         and collection = 'cubesRecords' and id like 'gf-%');
