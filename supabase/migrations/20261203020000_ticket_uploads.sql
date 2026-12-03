-- Ticket Booth moves fully into Hive. First, its attachments (photos and videos with a bug report), now that
-- tickets come straight to Hive instead of through Google Apps Script and
-- Drive. A private bucket: the form uploads with a one-time signed link Hive
-- hands it (netlify/functions/tickets.mjs), and people see a file only
-- through a signed link that runs out. No policies, so nobody reaches it
-- with a browser key.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ticket-uploads', 'ticket-uploads', false, 20971520, array['image/*', 'video/*'])
on conflict (id) do nothing;

-- Ticket Booth's work after a ticket is saved (the LearnLeaf task, the GitHub
-- issue) runs on Hive's timer (netlify/functions/tickets-run.mjs), so the
-- form answers at once. `filed` is false until that has been tried. Tickets
-- from before Hive took over were filed by the old script.
alter table tickets.tickets add column filed boolean not null default true;
alter table tickets.tickets alter column filed set default false;
create index tickets_unfiled on tickets.tickets (created_at) where not filed;
-- The LearnLeaf subject picked on the form (the app), for the task.
alter table tickets.tickets add column subject_id text not null default '' check (subject_id ~ '^[A-Za-z0-9_-]{0,100}$');

/* As before, and also subjectId. */
create or replace function core.tickets_update(id text, t jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare row_ tickets.tickets;
begin
  update tickets.tickets set
    attachments = case when t ? 'attachments' then coalesce(array(select jsonb_array_elements_text(t->'attachments')), '{}') else attachments end,
    task_id     = case when t ? 'taskId'    then coalesce(t->>'taskId', '')    else task_id end,
    issue_url   = case when t ? 'issueUrl'  then coalesce(t->>'issueUrl', '')  else issue_url end,
    pipeline    = case when t ? 'pipeline'  then coalesce(t->>'pipeline', '')  else pipeline end,
    subject_id  = case when t ? 'subjectId' then coalesce(t->>'subjectId', '') else subject_id end
  where ticket_id = id
  returning * into row_;
  return case when row_.ticket_id is null then null else tickets.as_json(row_) end;
end $$;

-- Things Hive has already told the owner about (a build question on an
-- issue), so each is emailed once.
create table tickets.seen (
  key text primary key check (length(key) between 1 and 300),
  at  timestamptz not null default now()
);
alter table tickets.seen enable row level security;
revoke all on tickets.seen from public, anon, authenticated;
grant all on tickets.seen to service_role;

/* Tickets whose follow-up work hasn't been tried yet, oldest first. */
create function core.tickets_unfiled() returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(tickets.as_json(t) || jsonb_build_object('subjectId', t.subject_id) order by t.created_at), '[]'::jsonb)
  from (select * from tickets.tickets where not filed order by created_at limit 20) t;
$$;

/* Mark a ticket's follow-up work done. */
create function core.tickets_filed(id text) returns void
language sql set search_path = '' as $$
  update tickets.tickets set filed = true where ticket_id = id;
$$;

/* Of these keys, the ones not seen before (and remember them all). */
create function core.tickets_first_seen(keys text[]) returns text[]
language sql set search_path = '' as $$
  with ins as (
    insert into tickets.seen (key) select distinct k from unnest(keys) k where k is not null
    on conflict (key) do nothing returning key
  ) select coalesce(array_agg(key), '{}') from ins;
$$;

revoke execute on function core.tickets_unfiled(), core.tickets_filed(text), core.tickets_first_seen(text[]) from public, anon, authenticated;
grant execute on function core.tickets_unfiled(), core.tickets_filed(text), core.tickets_first_seen(text[]) to service_role;
