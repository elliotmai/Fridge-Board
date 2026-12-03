\set ON_ERROR_STOP on
\o /dev/null

-- Browsers can't read the catalog at all.
set role anon;
do $$ begin
  begin perform count(*) from catalog.animal; assert false, 'anon read the catalog';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
set role authenticated;
do $$ begin
  begin perform count(*) from catalog.animal; assert false, 'authenticated read the catalog';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- The loader writes a three-generation family, with a stub for the granddam.
set role catalog_loader;
insert into catalog.animal (uid, name, name_norm, sex, dob) values
  ('GS', 'GRAND SIRE', 'GRAND SIRE', 'M', '2001-01-01'),
  ('TMP-GD', 'GRAND DAM', 'GRAND DAM', 'F', null),
  ('S', 'ZNT SIRE', 'ZNT SIRE', 'M', '2008-01-01'),
  ('D', 'ZNT DAM', 'ZNT DAM', 'F', '2009-01-01'),
  ('C', 'ZNT MONTEGO BAY 901W', 'ZNT MONTEGO BAY 901W', 'M', '2015-01-01'),
  ('GD', 'GRAND DAM', 'GRAND DAM', 'F', '2002-02-02');
update catalog.animal set sire_uid = 'GS', dam_uid = 'TMP-GD' where uid = 'S';
update catalog.animal set sire_uid = 'S', dam_uid = 'D' where uid = 'C';
insert into catalog.registration (association, reg_number, animal_uid, epds) values
  ('CHIA', 'MA1', 'C', '{"BW": 1.9}'), ('MAINE', '1', 'C', null), ('CHIA', 'X9', 'TMP-GD', null);
insert into catalog.defect_test values ('TMP-GD', 'TH', 'C'), ('GD', 'TH', 'F');

-- The stub turns out to be GD: fold it in. GD keeps its own TH result.
select catalog.merge_animals('GD', 'TMP-GD');
reset role;

set role catalog_reader;
do $$ begin
  assert not exists (select 1 from catalog.animal where uid = 'TMP-GD'), 'stub folded away';
  assert (select dam_uid from catalog.animal where uid = 'S') = 'GD', 'child repointed to the real animal';
  assert (select animal_uid from catalog.registration where reg_number = 'X9') = 'GD', 'registration moved';
  assert (select status from catalog.defect_test where animal_uid = 'GD' and defect = 'TH') = 'F', 'keep wins';

  assert (select count(*) from catalog.ancestors('C', 5)) = 4, 'sire, dam, sire''s sire, sire''s dam';
  assert (select count(*) from catalog.ancestors('C', 1)) = 2, 'one generation';
  assert (select path from catalog.ancestors('C', 5) where uid = 'GD') = array['sire', 'dam'], 'the sire''s dam';
  assert (select count(*) from catalog.animal where name_norm like '%MONTEGO BAY%') = 1, 'part-of-name search';

  begin insert into catalog.animal (uid) values ('nope'); assert false, 'reader wrote';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- An animal can't be its own parent.
do $$ begin
  begin update catalog.animal set sire_uid = 'C' where uid = 'C'; assert false, 'own sire';
  exception when check_violation then null; end;
end $$;
