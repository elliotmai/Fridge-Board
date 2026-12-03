-- A new ticket is filed (task, issue, build run) the moment it's submitted,
-- and again by the five-minute run if that didn't happen. Whichever gets here
-- first claims it, so it's never filed twice.
create function core.tickets_claim(id text) returns boolean
language sql set search_path = '' as $$
  with c as (update tickets.tickets set filed = true where ticket_id = id and not filed returning 1)
  select exists (select 1 from c);
$$;
revoke execute on function core.tickets_claim(text) from public, anon, authenticated;
grant execute on function core.tickets_claim(text) to service_role;
