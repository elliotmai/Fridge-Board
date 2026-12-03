-- The Claude Code session working on a ticket, so the admin page can link to
-- it. Hive fills it in when it starts the build routine for the ticket.
alter table tickets.tickets add column session_url text not null default ''
  check (session_url ~ '^(https://claude\.ai/code/[A-Za-z0-9_/-]{1,200})?$');

create or replace function tickets.as_json(t tickets.tickets) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'ticketId', t.ticket_id, 'createdAt', t.created_at, 'app', t.app, 'type', t.type,
    'title', t.title, 'details', t.details, 'email', t.email, 'name', t.name,
    'status', t.status, 'completedAt', t.completed_at, 'attachments', to_jsonb(t.attachments),
    'taskId', t.task_id, 'pipeline', t.pipeline, 'issueUrl', t.issue_url, 'sessionUrl', t.session_url);
$$;

/* As before, and also sessionUrl. */
create or replace function core.tickets_update(id text, t jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare row_ tickets.tickets;
begin
  update tickets.tickets set
    attachments = case when t ? 'attachments' then coalesce(array(select jsonb_array_elements_text(t->'attachments')), '{}') else attachments end,
    task_id     = case when t ? 'taskId'     then coalesce(t->>'taskId', '')     else task_id end,
    issue_url   = case when t ? 'issueUrl'   then coalesce(t->>'issueUrl', '')   else issue_url end,
    pipeline    = case when t ? 'pipeline'   then coalesce(t->>'pipeline', '')   else pipeline end,
    subject_id  = case when t ? 'subjectId'  then coalesce(t->>'subjectId', '')  else subject_id end,
    session_url = case when t ? 'sessionUrl' then coalesce(t->>'sessionUrl', '') else session_url end
  where ticket_id = id
  returning * into row_;
  return case when row_.ticket_id is null then null else tickets.as_json(row_) end;
end $$;
