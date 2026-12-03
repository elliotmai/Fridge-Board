-- Ticket Booth reports each ticket to Hive Brain as a session of the owner's
-- (working / needs you / done), so the Brain replaces Ticket Booth's admin
-- page. Hive calls this as the service role; it reports through brain.report
-- with a brain key it keeps for the owner, labeled "Ticket Booth". Revoking
-- that key in Hive stops the reports (a revoked key is never remade).
create or replace function core.tickets_brain(owner uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare h text;
begin
  select t.hash into h from core.api_tokens t
  where t.user_id = owner and t.app = 'brain' and t.label = 'Ticket Booth' and t.revoked_at is null
  order by t.created_at limit 1;
  if h is null then
    if exists (select 1 from core.api_tokens t where t.user_id = owner and t.app = 'brain' and t.label = 'Ticket Booth') then
      return null;
    end if;
    h := encode(sha256(convert_to(gen_random_uuid()::text || clock_timestamp()::text || random()::text, 'UTF8')), 'hex');
    insert into core.api_tokens (hash, user_id, app, label) values (h, owner, 'brain', 'Ticket Booth');
  end if;
  return brain.report(h, p);
end $$;
revoke execute on function core.tickets_brain(uuid, jsonb) from public, anon, authenticated;
grant execute on function core.tickets_brain(uuid, jsonb) to service_role;
