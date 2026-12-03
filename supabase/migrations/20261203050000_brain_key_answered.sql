/*
 * The person answered a piece of work's ask somewhere the work's own session
 * can't see (told the project coordinator, said it in another chat): mark it
 * answered, so it leaves Needs you. Finds the key's person's work by its
 * link (attrs.url, or a project thread's id in it) and adds a public
 * 'answered' event with next_owner 'claude' on its newest node, the same
 * event muster's hook sends when the person writes in the session itself.
 * Returns how many nodes the work has (0: nothing of theirs has that link).
 */
create function brain.key_answered(key_hash text, link text default null, thread text default null, note text default null)
returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := brain.key_user(key_hash);
  hits integer;
  newest uuid;
begin
  if coalesce(link, '') = '' and coalesce(thread, '') = '' then
    raise exception 'say which work: its link or thread id' using errcode = 'invalid_parameter_value';
  end if;
  if thread is not null and thread !~ '^cmsg_[A-Za-z0-9]{10,60}$' then
    raise exception 'thread must be a project thread id (cmsg_...)' using errcode = 'invalid_parameter_value';
  end if;
  select count(*), (array_agg(n.id order by n.last_seen_at desc nulls last))[1] into hits, newest
  from brain.nodes n
  where n.owner_id = me and n.kind in ('session', 'chat')
    and ((link is not null and n.attrs ->> 'url' = link)
      or (thread is not null and n.attrs ->> 'url' like '%thread=' || thread));
  if hits = 0 then return 0; end if;
  insert into brain.events (node_id, owner_id, type, summary, next_owner, private)
  values (newest, me, 'answered', brain.clip(coalesce(nullif(note, ''), 'The person answered this elsewhere'), 500), 'claude', false);
  return hits;
end $$;

revoke execute on function brain.key_answered(text, text, text, text) from public, anon, authenticated;
grant execute on function brain.key_answered(text, text, text, text) to service_role;
