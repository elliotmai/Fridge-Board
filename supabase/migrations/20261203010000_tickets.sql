-- Ticket Booth's tickets (bug reports and feature requests), moved off its
-- Google Sheet. Ticket Booth's Apps Script still does the work around a
-- ticket (emails, the LearnLeaf task, the GitHub issue, Drive attachments);
-- it keeps the tickets here through Hive (netlify/functions/tickets.mjs),
-- using the app key Hive already made it for notifications.
--
--   tickets.tickets  one row per ticket
--   tickets.apps     the app picker's list when LearnLeaf isn't set up
--
-- Nobody reaches these tables from a browser: only Hive's server (service
-- role), through the core.tickets_* functions below.

create schema if not exists tickets;
revoke all on schema tickets from public, anon, authenticated;
grant usage on schema tickets to service_role;

-- The running number in a ticket id (yyMMdd-N). Carries on from the sheet.
create sequence tickets.ticket_no start 36;

create table tickets.tickets (
  ticket_id    text primary key check (ticket_id ~ '^[0-9]{6}-[0-9]{1,9}$'),
  created_at   timestamptz not null default now(),
  app          text not null check (length(app) between 1 and 120),
  type         text not null default 'bug' check (length(type) between 1 and 40),
  title        text not null check (length(title) between 1 and 500),
  details      text not null check (length(details) between 1 and 20000),
  email        text not null check (length(email) between 3 and 320),
  name         text not null default '' check (length(name) <= 200),
  status       text not null default 'Open' check (status in ('Open', 'Complete')),
  completed_at timestamptz,
  -- Links to the files on Drive, one per attachment.
  attachments  text[] not null default '{}',
  task_id      text not null default '' check (length(task_id) <= 200),
  -- What the build pipeline is doing with it ("Building", "PR: …", "Needs info: …").
  pipeline     text not null default '' check (length(pipeline) <= 4000),
  issue_url    text not null default '' check (length(issue_url) <= 500)
);
create index tickets_open on tickets.tickets (created_at) where status = 'Open';

create table tickets.apps (
  name text primary key check (length(name) between 1 and 120)
);
insert into tickets.apps (name) values
  ('Alcohol Tracker'), ('Landlord'), ('LearnLeaf Organizer'), ('Let''s Eat'), ('MyKitchenHub'), ('Our Den'),
  ('wander'), ('Weather Monitor'), ('ZNT Manager'), ('Ticket Booth'), ('Side Quest');

alter table tickets.tickets enable row level security;
alter table tickets.apps enable row level security;
revoke all on all tables in schema tickets from public, anon, authenticated;
grant all on all tables in schema tickets to service_role;
grant usage on all sequences in schema tickets to service_role;

/* A ticket as Ticket Booth reads it. */
create function tickets.as_json(t tickets.tickets) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'ticketId', t.ticket_id, 'createdAt', t.created_at, 'app', t.app, 'type', t.type,
    'title', t.title, 'details', t.details, 'email', t.email, 'name', t.name,
    'status', t.status, 'completedAt', t.completed_at, 'attachments', to_jsonb(t.attachments),
    'taskId', t.task_id, 'pipeline', t.pipeline, 'issueUrl', t.issue_url);
$$;

/* A new ticket: { app, type, title, details, email, name }. Its id is made here. */
create function core.tickets_create(t jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare row_ tickets.tickets;
begin
  insert into tickets.tickets (ticket_id, app, type, title, details, email, name)
  values (
    to_char(now() at time zone 'America/Chicago', 'YYMMDD') || '-' || nextval('tickets.ticket_no'),
    trim(t->>'app'), coalesce(nullif(trim(t->>'type'), ''), 'bug'), trim(t->>'title'),
    trim(t->>'details'), trim(t->>'email'), coalesce(trim(t->>'name'), ''))
  returning * into row_;
  return tickets.as_json(row_);
end $$;

/* Change what Ticket Booth fills in after a ticket is made: attachments,
   taskId, issueUrl, pipeline (only the keys given). Null when no such ticket. */
create function core.tickets_update(id text, t jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare row_ tickets.tickets;
begin
  update tickets.tickets set
    attachments = case when t ? 'attachments' then coalesce(array(select jsonb_array_elements_text(t->'attachments')), '{}') else attachments end,
    task_id     = case when t ? 'taskId'   then coalesce(t->>'taskId', '')   else task_id end,
    issue_url   = case when t ? 'issueUrl' then coalesce(t->>'issueUrl', '') else issue_url end,
    pipeline    = case when t ? 'pipeline' then coalesce(t->>'pipeline', '') else pipeline end
  where ticket_id = id
  returning * into row_;
  return case when row_.ticket_id is null then null else tickets.as_json(row_) end;
end $$;

/* Mark a ticket done. `changed` is true only the first time, so the
   submitter is emailed once however many ways it gets closed. */
create function core.tickets_complete(id text) returns jsonb
language plpgsql set search_path = '' as $$
declare row_ tickets.tickets; was text;
begin
  select status into was from tickets.tickets where ticket_id = id for update;
  if not found then return null; end if;
  update tickets.tickets set status = 'Complete', completed_at = coalesce(completed_at, now())
  where ticket_id = id returning * into row_;
  return jsonb_build_object('changed', was <> 'Complete', 'ticket', tickets.as_json(row_));
end $$;

/* Tickets, newest first. f: { status?: 'Open'|'Complete', unpicked?: true
   (no pipeline state yet), withTask?: true, since?: timestamptz, limit? }. */
create function core.tickets_list(f jsonb) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(tickets.as_json(t) order by t.created_at desc), '[]'::jsonb)
  from (
    select * from tickets.tickets t
    where (f->>'status' is null or t.status = f->>'status')
      and (coalesce((f->>'unpicked')::boolean, false) = false or t.pipeline = '')
      and (coalesce((f->>'withTask')::boolean, false) = false or t.task_id <> '')
      and (f->>'since' is null or t.created_at >= (f->>'since')::timestamptz)
    order by t.created_at desc
    limit greatest(1, least(coalesce((f->>'limit')::integer, 500), 1000))
  ) t;
$$;

/* One ticket by id, or null. */
create function core.tickets_get(id text) returns jsonb
language sql stable set search_path = '' as $$
  select tickets.as_json(t) from tickets.tickets t where t.ticket_id = id;
$$;

/* The app picker's list (when LearnLeaf isn't set up). */
create function core.tickets_apps() returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(name order by name), '[]'::jsonb) from tickets.apps;
$$;

revoke execute on function core.tickets_create(jsonb), core.tickets_update(text, jsonb), core.tickets_complete(text),
  core.tickets_list(jsonb), core.tickets_get(text), core.tickets_apps() from public, anon, authenticated;
grant execute on function core.tickets_create(jsonb), core.tickets_update(text, jsonb), core.tickets_complete(text),
  core.tickets_list(jsonb), core.tickets_get(text), core.tickets_apps() to service_role;
revoke execute on all functions in schema tickets from public, anon, authenticated;
grant execute on function tickets.as_json(tickets.tickets) to service_role;
