/*
 * Facts keep their line breaks.
 *
 * brain.redact turns every control character, newlines included, into a space,
 * so a fact saved with several lines (the Workshop's journal, stream and log)
 * came back as one long line. brain.clip_body does the same secret cleaning but
 * keeps newlines: it swaps them for a private-use character, redacts, and swaps
 * them back. Only a fact's body uses it (titles and the rest stay one line).
 * Facts already saved stay as they are; new writes keep their lines.
 */
create function brain.clip_body(t text, n integer) returns text
language sql immutable set search_path = '' as $$
  select nullif(left(btrim(replace(brain.redact(replace(replace(t, E'\r', ''), E'\n', E'\ue000')), E'\ue000', E'\n')), n), '')
$$;
revoke execute on function brain.clip_body(text, integer) from public, anon, authenticated;

create or replace function brain.learn(me uuid, hid uuid, nid uuid, vis text, k jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  subj text := nullif(lower(btrim(k ->> 'subject')), '');
  ttl  text := brain.clip(k ->> 'title', 200);
  bod  text := brain.clip_body(k ->> 'body', 20000);
  src  text := brain.clip(k ->> 'source_url', 1000);
  old  brain.knowledge;
  new_id uuid;
begin
  if ttl is null or bod is null then return null; end if;
  if subj is not null and subj !~ '^[a-z0-9][a-z0-9_.:/-]{0,199}$' then subj := null; end if;
  if subj is not null then
    select * into old from brain.knowledge
    where scope = coalesce(hid, me) and subject = subj and status = 'current'
    order by created_at desc limit 1;
  end if;

  if old.id is not null and old.body = bod then
    update brain.knowledge set verified_at = now(), source_url = coalesce(src, source_url) where id = old.id;
    return old.id;
  end if;

  insert into brain.knowledge (node_id, owner_id, household_id, visibility, subject, title, body, source_url, source_hash, status)
  values (nid, me, hid, coalesce(vis, 'household'), subj, ttl, bod, src, brain.clip(k ->> 'source_hash', 128),
          case when old.id is not null and old.source_url is not null and src is null then 'disputed' else 'current' end)
  returning id into new_id;

  if old.id is not null and not (old.source_url is not null and src is null) then
    update brain.knowledge set status = 'superseded', superseded_by = new_id where id = old.id;
  end if;
  return new_id;
end $$;
