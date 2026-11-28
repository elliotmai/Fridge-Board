\set ON_ERROR_STOP on
\o /dev/null
-- Hive Brain connector: a brain key reads back only what its person may see,
-- by the same rules as Hive; a revoked key reads nothing; only the server can ask.
insert into auth.users (id, email, email_confirmed_at) values
  ('c0c0c0c0-0000-0000-0000-000000000001', 'ana@connector.test', now()),
  ('c0c0c0c0-0000-0000-0000-000000000002', 'ben@connector.test', now()),
  ('c0c0c0c0-0000-0000-0000-000000000003', 'cy@connector.test', now());

set role authenticated;
select set_config('request.jwt.claim.sub', 'c0c0c0c0-0000-0000-0000-000000000001', false);
create temp table ch as select core.create_household('Connector home') as id;
grant select on ch to authenticated, service_role;
create temp table cinv as select core.create_invite((select id from ch)) as code;
grant select on cinv to authenticated, service_role;
create temp table ckeys (who text, k text);
grant all on ckeys to authenticated, service_role;
insert into ckeys select 'ana', brain.create_key('Claude connector');
select set_config('request.jwt.claim.sub', 'c0c0c0c0-0000-0000-0000-000000000002', false);
select core.join_household((select code from cinv));
insert into ckeys select 'ben', brain.create_key('Ben');
select set_config('request.jwt.claim.sub', 'c0c0c0c0-0000-0000-0000-000000000003', false);
select core.create_household('Cy''s place');
insert into ckeys select 'cy', brain.create_key('Cy');

-- People can't use the key functions themselves, even with a key.
do $$ begin
  perform * from brain.key_search(encode(extensions.digest((select k from ckeys where who = 'cy'), 'sha256'), 'hex'), 'x');
  raise exception 'people can''t call key_search';
exception when insufficient_privilege then null; end $$;
reset role;

create temp table chh (who text, hash text);
insert into chh select who, encode(extensions.digest(k, 'sha256'), 'hex') from ckeys;
grant select on chh to service_role;

set role service_role;
-- Ana's chat, shared, with a fact; a private chat; a prompt.
select brain.report((select hash from chh where who = 'ana'), '{
  "project": "claude.ai chats",
  "node": {"key": "chat:aaa111", "kind": "chat", "title": "Plan the garden"},
  "event": {"type": "reply", "summary": "Picked raised beds", "next_owner": "you", "next_line": "Order cedar"},
  "knowledge": [{"subject": "garden.beds", "title": "Garden beds", "body": "Raised cedar beds, four by eight feet."}]}');
select brain.report((select hash from chh where who = 'ana'), '{
  "visibility": "private",
  "node": {"key": "chat:bbb222", "kind": "chat", "title": "Birthday surprise"},
  "event": {"type": "reply", "summary": "Booked the cabin"},
  "knowledge": [{"subject": "surprise.cabin", "title": "Surprise cabin", "body": "Cabin booked for the birthday."}]}');
select brain.report((select hash from chh where who = 'ana'), '{
  "node": {"key": "chat:aaa111"}, "event": {"type": "prompt", "summary": "what wood lasts longest"}}');
-- A correction supersedes the first garden fact.
select brain.report((select hash from chh where who = 'ana'), '{
  "node": {"key": "chat:aaa111"},
  "knowledge": [{"subject": "garden.beds", "title": "Garden beds", "body": "Raised cedar beds, four by ten feet."}]}');
-- Cy, in another household, knows something about gardens too.
select brain.report((select hash from chh where who = 'cy'), '{
  "node": {"key": "chat:ccc333", "kind": "chat", "title": "Cy garden"},
  "event": {"type": "reply", "summary": "Cy planted garden tomatoes"},
  "knowledge": [{"subject": "garden.tomatoes", "title": "Cy garden tomatoes", "body": "Tomatoes in the garden."}]}');

do $$
declare a text := (select hash from chh where who = 'ana');
        b text := (select hash from chh where who = 'ben');
        c text := (select hash from chh where who = 'cy');
begin
  -- Search.
  assert (select body from brain.key_search(a, 'garden beds') limit 1) = 'Raised cedar beds, four by ten feet.',
    'Ana finds the current fact first';
  assert not exists (select 1 from brain.key_search(a, 'garden') where status = 'superseded'), 'superseded stays out';
  assert exists (select 1 from brain.key_search(a, 'cabin')), 'Ana sees her own private fact';
  assert (select about from brain.key_search(a, 'garden beds') limit 1) = 'Plan the garden', 'says what it is about';
  assert exists (select 1 from brain.key_search(b, 'garden beds')), 'Ben sees the shared fact';
  assert not exists (select 1 from brain.key_search(b, 'cabin')), 'but not Ana''s private one';
  assert not exists (select 1 from brain.key_search(b, 'tomatoes')), 'nor another household''s';
  assert not exists (select 1 from brain.key_search(c, 'beds')), 'Cy sees none of Ana''s';
  assert (select count(*) from brain.key_search(a, null, 50)) = 2, 'no words: the newest facts Ana may see';
  assert (select count(*) from brain.key_search(a, '', 1)) = 1, 'limit is kept';

  -- Read one in full, with what it replaced.
  assert (select jsonb_array_length(replaces) from brain.key_read(a,
            (select id from brain.knowledge where body = 'Raised cedar beds, four by ten feet.'))) = 1,
    'a fact shows what it replaced';
  assert not exists (select 1 from brain.key_read(b, (select id from brain.knowledge where subject = 'surprise.cabin'))),
    'Ben can''t read Ana''s private fact by id';

  -- Activity.
  assert exists (select 1 from brain.key_activity(a) where summary = 'Picked raised beds' and next_line = 'Order cedar'),
    'Ana sees her chat''s reply and What''s Next';
  assert exists (select 1 from brain.key_activity(a) where type = 'prompt'), 'and her own prompt';
  assert exists (select 1 from brain.key_activity(a, 'claude.ai')), 'about matches the planet';
  assert not exists (select 1 from brain.key_activity(a, 'nothing like this')), 'about narrows';
  assert exists (select 1 from brain.key_activity(b) where summary = 'Picked raised beds'), 'Ben sees the shared chat';
  assert not exists (select 1 from brain.key_activity(b) where type = 'prompt'), 'not Ana''s prompt';
  assert not exists (select 1 from brain.key_activity(b) where summary = 'Booked the cabin'), 'not her private chat';
  assert not exists (select 1 from brain.key_activity(b) where summary like 'Cy%'), 'not another household''s';
  assert (select count(*) from brain.key_activity(a, '%')) = 0, 'a % in about is a plain character';
end $$;

-- A wrong key, and a revoked one, read nothing.
do $$ begin
  perform * from brain.key_search(repeat('0', 64), 'garden');
  raise exception 'unknown keys are refused';
exception when insufficient_privilege then null; end $$;
reset role;
update core.api_tokens set revoked_at = now() where hash = (select hash from chh where who = 'ben');
set role service_role;
do $$ begin
  perform * from brain.key_activity((select hash from chh where who = 'ben'));
  raise exception 'revoked keys are refused';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform brain.key_user((select hash from chh where who = 'ben'));
  raise exception 'revoked keys have no person';
exception when insufficient_privilege then null; end $$;
reset role;
\o
\echo brain connector: ok
