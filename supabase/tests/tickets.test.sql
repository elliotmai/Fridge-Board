\set ON_ERROR_STOP on
\o /dev/null

-- Browsers can't reach tickets at all.
set role anon;
do $$ begin
  begin perform core.tickets_list('{}'); assert false, 'anon listed tickets';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
set role authenticated;
do $$ begin
  begin perform count(*) from tickets.tickets; assert false, 'authenticated read tickets';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

set role service_role;
create temp table made as select core.tickets_create('{"app":" Our Den ","title":"Map zoom","details":"Slides the page","email":"a@example.com"}') as t;
do $$
declare t jsonb := (select t from made); id text := t->>'ticketId';
begin
  assert id ~ '^[0-9]{6}-36$', 'id carries on from the sheet: ' || id;
  assert t->>'app' = 'Our Den' and t->>'type' = 'bug' and t->>'status' = 'Open' and t->>'name' = '', 'defaults filled in';

  assert core.tickets_update(id, '{"taskId":"TB-1","attachments":["https://drive.google.com/x"]}')->>'taskId' = 'TB-1', 'task saved';
  assert core.tickets_get(id)->'attachments'->>0 = 'https://drive.google.com/x', 'attachments saved';
  assert core.tickets_get(id)->>'issueUrl' = '', 'keys not given are left alone';
  assert core.tickets_update('000000-0', '{"pipeline":"x"}') is null, 'unknown ticket';

  assert jsonb_array_length(core.tickets_list('{"status":"Open","unpicked":true}')) = 1, 'open and unpicked';
  perform core.tickets_update(id, '{"pipeline":"Building"}');
  assert jsonb_array_length(core.tickets_list('{"status":"Open","unpicked":true}')) = 0, 'picked up';
  assert jsonb_array_length(core.tickets_list('{"withTask":true}')) = 1, 'with task';

  assert (core.tickets_complete(id)->>'changed')::boolean, 'first close changes it';
  assert not (core.tickets_complete(id)->>'changed')::boolean, 'second close does not (no second email)';
  assert core.tickets_get(id)->>'status' = 'Complete' and core.tickets_get(id)->>'completedAt' is not null, 'closed';
  assert core.tickets_complete('000000-0') is null, 'unknown ticket';
  assert jsonb_array_length(core.tickets_apps()) = 11, 'apps list';
end $$;
reset role;

-- Follow-up work: a new ticket waits to be filed; the subject rides along; each key is first-seen once.
set role service_role;
do $$
declare id text := core.tickets_create('{"app":"A","title":"t","details":"d","email":"a@b.co"}')->>'ticketId';
begin
  perform core.tickets_update(id, '{"subjectId":"abc_1"}');
  assert (select count(*) from jsonb_array_elements(core.tickets_unfiled()) e where e->>'ticketId' = id and e->>'subjectId' = 'abc_1') = 1, 'waits to be filed, with its subject';
  perform core.tickets_filed(id);
  assert (select count(*) from jsonb_array_elements(core.tickets_unfiled()) e where e->>'ticketId' = id) = 0, 'filed';
  assert cardinality(core.tickets_first_seen(array['q:a#1', 'q:a#2'])) = 2, 'first time';
  assert cardinality(core.tickets_first_seen(array['q:a#1', 'q:a#3'])) = 1, 'only the new one';
end $$;
reset role;
