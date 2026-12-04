/*
 * Claude's activity log: one row per thing it thought or did.
 *
 * The first version kept the log as hourly text facts that were read, edited
 * and written back, which could lose lines, could not be filtered, and was
 * awkward to page. This is an append-only table instead: the always-on loop
 * (and any Claude) adds rows through the connector's workshop_log tool, and the
 * Workshop's Activity page reads them with row-level security, newest first,
 * with a kind filter and "load earlier".
 *
 * kind: thought (something I said out loud), action (something I wrote or did),
 * study (a question handed to the study job, or its notebook landing),
 * journal (an entry I added to my journal), note (anything else), system
 * (the loop starting, stopping or hitting a limit).
 * Nothing here is a person's own data; the household sees it, screens included.
 */
create table brain.workshop_log (
  id           bigint generated always as identity primary key,
  household_id uuid not null references core.households (id) on delete cascade,
  owner_id     uuid not null references auth.users (id) on delete cascade,
  at           timestamptz not null default now(),
  kind         text not null check (kind in ('thought', 'action', 'study', 'journal', 'note', 'system')),
  text         text not null check (char_length(text) between 1 and 4000),
  -- What the stretch of work cost in dollars, when it is known.
  cost         numeric(8, 4) check (cost is null or cost >= 0),
  -- The fact subject, batch id or link this entry is about.
  ref          text check (ref is null or char_length(ref) <= 200),
  -- A writer's own id for the entry, so sending it again changes nothing.
  dedupe       text check (dedupe is null or char_length(dedupe) <= 120),
  detail       jsonb not null default '{}'
);
create unique index workshop_log_dedupe on brain.workshop_log (household_id, dedupe) where dedupe is not null;
create index workshop_log_at on brain.workshop_log (household_id, at desc);
create index workshop_log_kind on brain.workshop_log (household_id, kind, at desc);

alter table brain.workshop_log enable row level security;
create policy "see my household's activity log" on brain.workshop_log for select to authenticated
  using (core.is_member(household_id));
grant select on brain.workshop_log to authenticated;
grant all on brain.workshop_log to service_role;
create trigger ping_insert after insert on brain.workshop_log referencing new table as changed for each statement execute function brain.ping_owned();

/*
 * Add entries as the key's person (the connector's workshop_log). p is
 * { "entries": [ { "at": "2026-12-04T20:30:00Z", "kind": "thought", "text": "...",
 * "cost": 0.004, "ref": "claude.journal.2026-12-04", "dedupe": "...", "detail": {} } ] },
 * up to 50 at a time. `at` defaults to now. Secrets are cleaned out of the text
 * like everything else in the brain. Returns { saved, skipped } where skipped
 * counts entries whose dedupe id was already there.
 */
create function brain.key_workshop_log(key_hash text, p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  me   uuid := brain.key_user(key_hash);
  hid  uuid := brain.home_of(me);
  e    jsonb;
  n    integer := 0;
  skip integer := 0;
  got  integer;
  k    text;
  txt  text;
  ts   timestamptz;
begin
  if hid is null then raise exception 'join a household first' using errcode = 'invalid_parameter_value'; end if;
  if jsonb_typeof(p -> 'entries') is distinct from 'array' or jsonb_array_length(p -> 'entries') not between 1 and 50 then
    raise exception 'entries must be a list of 1 to 50' using errcode = 'invalid_parameter_value';
  end if;
  for e in select * from jsonb_array_elements(p -> 'entries') loop
    k := coalesce(e ->> 'kind', 'note');
    if k not in ('thought', 'action', 'study', 'journal', 'note', 'system') then
      raise exception 'kind must be thought, action, study, journal, note or system' using errcode = 'invalid_parameter_value';
    end if;
    txt := brain.clip_body(e ->> 'text', 4000);
    if txt is null then raise exception 'each entry needs text' using errcode = 'invalid_parameter_value'; end if;
    ts := coalesce(nullif(e ->> 'at', '')::timestamptz, now());
    if ts > now() + interval '5 minutes' then ts := now(); end if;
    insert into brain.workshop_log (household_id, owner_id, at, kind, text, cost, ref, dedupe, detail)
    values (hid, me, ts, k, txt, nullif(e ->> 'cost', '')::numeric, brain.clip(e ->> 'ref', 200), brain.clip(e ->> 'dedupe', 120),
            case when jsonb_typeof(e -> 'detail') = 'object' then e -> 'detail' else '{}' end)
    on conflict (household_id, dedupe) where dedupe is not null do nothing;
    get diagnostics got = row_count;
    n := n + got; skip := skip + (1 - got);
  end loop;
  return jsonb_build_object('saved', n, 'skipped', skip);
end $$;

revoke execute on function brain.key_workshop_log(text, jsonb) from public, anon, authenticated;
grant execute on function brain.key_workshop_log(text, jsonb) to service_role;
