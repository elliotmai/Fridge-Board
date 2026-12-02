-- Hive notifications, part two: every app through one topic per person
-- (netlify/lib/notify.mjs), with each person's own say over what reaches them.
--
--   notify.prefs    which apps may notify a person, their quiet hours and
--                   time zone (Hive Account > Phone notifications)
--   notify.queue    notifications held back: for the 9 AM batch (`digest`), or
--                   because they arrived during quiet hours (`quiet`)
--   notify.events   things that happened in an app's tables that someone may
--                   want to hear about, written by the triggers below and
--                   turned into notifications by Hive every two minutes
--                   (netlify/functions/notify-run.mjs)
--   notify.runs     which once-a-day jobs already ran, so a job runs once
--
-- Nobody reaches these tables from a browser: Hive's server (service role)
-- reads and writes them. The triggers keep only ids and short facts, never
-- what someone wrote (a Den answer's text never leaves den.items).
--
-- A trigger never stops the write it watches: anything that goes wrong in one
-- is swallowed, so the worst case is a notification that doesn't arrive.

create schema if not exists notify;
revoke all on schema notify from public, anon, authenticated;
grant usage on schema notify to service_role;

create table notify.prefs (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  apps_off    text[] not null default '{}',
  quiet_start smallint check (quiet_start between 0 and 23),
  quiet_end   smallint check (quiet_end between 0 and 23),
  time_zone   text not null default 'America/Chicago' check (time_zone ~ '^[A-Za-z0-9_+-]+(/[A-Za-z0-9_+-]+){0,2}$'),
  updated_at  timestamptz not null default now()
);

create table notify.queue (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  app        text check (app ~ '^[a-z0-9-]{1,32}$'),
  reason     text not null check (reason in ('digest', 'quiet')),
  note       jsonb not null,
  due_at     timestamptz not null,
  created_at timestamptz not null default now(),
  sent_at    timestamptz
);
create index notify_queue_due on notify.queue (due_at) where sent_at is null;

create table notify.events (
  id         bigint generated always as identity primary key,
  app        text not null,
  kind       text not null,
  actor      uuid,
  ref        jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  handled_at timestamptz
);
create index notify_events_open on notify.events (id) where handled_at is null;

create table notify.runs (
  job text not null,
  day date not null,
  at  timestamptz not null default now(),
  primary key (job, day)
);

revoke all on all tables in schema notify from public, anon, authenticated;
grant all on all tables in schema notify to service_role;
grant usage on all sequences in schema notify to service_role;

-- Tidy: sent notifications and handled events after two weeks.
create function notify.tidy() returns void
language sql set search_path = '' as $$
  delete from notify.queue where sent_at < now() - interval '14 days';
  delete from notify.events where handled_at < now() - interval '14 days';
  delete from notify.runs where day < current_date - 30;
$$;

/* ------------------------------------------------------------ triggers -- */

-- Wander: a change to a trip (its activity log) and someone added to a trip.
-- Imports (wander.trusted) are history, not news.
create function notify.on_wander() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  -- Who did it: the signed-in person, or for a change made on someone's
  -- behalf (Hive Brain, the service role) the actor the activity log names.
  actor uuid := coalesce(auth.uid(), case when new.data ->> 'actor_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                          then (new.data ->> 'actor_id')::uuid end);
begin
  begin
    if current_setting('wander.trusted', true) = 'on' then return null; end if;
    if new.collection = 'trip_activity' then
      if new.data ->> 'entity' in ('event', 'poll', 'trip')
         and not (new.data ->> 'entity' = 'poll' and new.data ->> 'action' <> 'create') then
        insert into notify.events (app, kind, actor, ref) values ('wander', 'activity', actor, jsonb_build_object(
          'trip_id', new.data ->> 'trip_id', 'entity', new.data ->> 'entity', 'action', new.data ->> 'action',
          'summary', left(new.data ->> 'summary', 200), 'actor_name', left(new.data ->> 'actor_name', 80)));
      end if;
    elsif new.collection = 'trip_members' then
      if new.data ->> 'user_id' is distinct from auth.uid()::text then
        insert into notify.events (app, kind, actor, ref) values ('wander', 'added', auth.uid(), jsonb_build_object(
          'trip_id', new.data ->> 'trip_id', 'user_id', new.data ->> 'user_id'));
      end if;
    end if;
  exception when others then null;
  end;
  return null;
end $$;
create trigger notify_events after insert on wander.docs
  for each row when (new.collection in ('trip_activity', 'trip_members')) execute function notify.on_wander();

-- Our Den: a partner answered today's question. Only that they did, never the answer.
create function notify.on_den() returns trigger
language plpgsql security definer set search_path = '' as $$
declare me text := auth.uid()::text;
begin
  begin
    if me is not null and new.collection = 'answers'
       and coalesce(new.data -> 'answers', '{}'::jsonb) ? me
       and not (tg_op = 'UPDATE' and coalesce(old.data -> 'answers', '{}'::jsonb) ? me)
       and new.id >= to_char(current_date - 1, 'YYYY-MM-DD') then
      insert into notify.events (app, kind, actor, ref) values ('den', 'answered', auth.uid(), jsonb_build_object('couple_id', new.couple_id, 'day', new.id));
    end if;
  exception when others then null;
  end;
  return null;
end $$;
create trigger notify_events after insert or update on den.items
  for each row when (new.collection = 'answers') execute function notify.on_den();

-- SideQuest: a friend invited you to a game.
create function notify.on_sidequest() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  begin
    if current_setting('sidequest.trusted', true) = 'on' then return null; end if;
    if new.parent = 'invites' and new.data ->> 'toUid' is not null then
      insert into notify.events (app, kind, actor, ref) values ('sidequest', 'invite', auth.uid(), jsonb_build_object(
        'to', new.data ->> 'toUid', 'from_name', left(new.data ->> 'fromName', 80), 'code', left(new.data ->> 'code', 20),
        'pack', left(new.data ->> 'packName', 80)));
    end if;
  exception when others then null;
  end;
  return null;
end $$;
create trigger notify_events after insert on sidequest.docs
  for each row when (new.parent = 'invites') execute function notify.on_sidequest();

-- KitchenHub: someone added to the shopping list (by hand; the meal plan's own
-- additions have no person behind them and stay quiet).
create function notify.on_kitchen() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  begin
    if auth.uid() is not null and new.parent = 'shoppingItems' then
      insert into notify.events (app, kind, actor, ref) values ('kitchenhub', 'shopping', auth.uid(), jsonb_build_object(
        'household_id', new.household_id, 'name', left(coalesce(new.data ->> 'name', new.data ->> 'itemName'), 80)));
    end if;
  exception when others then null;
  end;
  return null;
end $$;
create trigger notify_events after insert on kitchen.docs
  for each row when (new.parent = 'shoppingItems') execute function notify.on_kitchen();

-- Pool: a sensor went offline (pool.sensor_health marks it after 20 silent minutes).
create function notify.on_pool() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  begin
    if new.data ->> 'event' = 'offline' then
      insert into notify.events (app, kind, actor, ref) values ('pool', 'offline', null, jsonb_build_object(
        'household_id', new.household_id, 'sensor', new.data ->> 'sensorId',
        'name', (select left(s.data ->> 'displayName', 60) from pool.sensors s where s.household_id = new.household_id and s.id = new.data ->> 'sensorId')));
    end if;
  exception when others then null;
  end;
  return null;
end $$;
create trigger notify_events after insert on pool.sensor_events
  for each row execute function notify.on_pool();

/* ---------------------------------------- Hive's server (service role) -- */

/* People's settings, for these people ({ user_id: {...} }); missing means the defaults. */
create function core.notify_prefs_for(uids uuid[]) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_object_agg(user_id, jsonb_build_object('apps_off', apps_off, 'quiet_start', quiet_start,
    'quiet_end', quiet_end, 'time_zone', time_zone)), '{}'::jsonb)
  from notify.prefs where user_id = any(uids);
$$;

/* Save one person's settings. */
create function core.notify_prefs_set(uid uuid, apps_off_ text[], quiet_start_ smallint, quiet_end_ smallint, time_zone_ text) returns jsonb
language sql set search_path = '' as $$
  insert into notify.prefs (user_id, apps_off, quiet_start, quiet_end, time_zone, updated_at)
  values (uid, coalesce(apps_off_, '{}'), quiet_start_, quiet_end_, coalesce(time_zone_, 'America/Chicago'), now())
  on conflict (user_id) do update set apps_off = excluded.apps_off, quiet_start = excluded.quiet_start,
    quiet_end = excluded.quiet_end, time_zone = excluded.time_zone, updated_at = now()
  returning jsonb_build_object('apps_off', apps_off, 'quiet_start', quiet_start, 'quiet_end', quiet_end, 'time_zone', time_zone);
$$;

/* Hold notifications: rows [{ user_id, app, reason, note, due_at }]. */
create function core.notify_hold(rows jsonb) returns integer
language plpgsql set search_path = '' as $$
declare n integer;
begin
  insert into notify.queue (user_id, app, reason, note, due_at)
  select r.user_id, r.app, r.reason, r.note, r.due_at
  from jsonb_to_recordset(rows) as r (user_id uuid, app text, reason text, note jsonb, due_at timestamptz);
  get diagnostics n = row_count;
  return n;
end $$;

/* Take what is due now (marked sent as it is taken, so two runs never both send it). */
create function core.notify_take_due(max_ integer) returns jsonb
language sql set search_path = '' as $$
  with due as (
    select id from notify.queue where sent_at is null and due_at <= now()
    order by due_at limit greatest(1, least(max_, 500)) for update skip locked
  ), took as (
    update notify.queue q set sent_at = now() from due where q.id = due.id
    returning q.user_id, q.app, q.reason, q.note, q.created_at
  )
  select coalesce(jsonb_agg(took order by created_at), '[]'::jsonb) from took;
$$;

/* Take new app events (marked handled as they are taken). */
create function core.notify_take_events(max_ integer) returns jsonb
language sql set search_path = '' as $$
  with e as (
    select id from notify.events where handled_at is null
    order by id limit greatest(1, least(max_, 500)) for update skip locked
  ), took as (
    update notify.events v set handled_at = now() from e where v.id = e.id
    returning v.id, v.app, v.kind, v.actor, v.ref, v.created_at
  )
  select coalesce(jsonb_agg(took order by id), '[]'::jsonb) from took;
$$;

/* True the first time a once-a-day job asks for this day, false after. */
create function core.notify_once(job_ text, day_ date) returns boolean
language plpgsql set search_path = '' as $$
begin
  insert into notify.runs (job, day) values (job_, day_);
  return true;
exception when unique_violation then
  return false;
end $$;

/* A once-a-day job that failed: forget it ran, so the next run tries again. */
create function core.notify_forget_run(job_ text, day_ date) returns void
language sql set search_path = '' as $$
  delete from notify.runs where job = job_ and day = day_;
$$;

/* What an event needs to become a notification: a trip's name and travelers, a den's partners. */
create function core.notify_trip(trip text) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'name', (select data ->> 'name' from wander.docs where collection = 'trips' and id = trip),
    'members', coalesce((select jsonb_agg(distinct data ->> 'user_id') from wander.docs
                         where collection = 'trip_members' and data ->> 'trip_id' = trip and data ->> 'user_id' is not null), '[]'::jsonb));
$$;

create function core.notify_den_partners(couple text) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(user_id), '[]'::jsonb) from den.members where couple_id = couple;
$$;

/* Everyone with any household, for the morning jobs: [{ user_id, household_id, email, name }]. People only. */
create function core.notify_people() returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('user_id', m.user_id, 'household_id', m.household_id,
    'email', p.email, 'name', coalesce(p.display_name, split_part(p.email, '@', 1)))), '[]'::jsonb)
  from core.household_members m join core.profiles p on p.id = m.user_id
  where m.role <> 'screen';
$$;

revoke execute on function core.notify_prefs_for(uuid[]), core.notify_prefs_set(uuid, text[], smallint, smallint, text),
  core.notify_hold(jsonb), core.notify_take_due(integer), core.notify_take_events(integer), core.notify_once(text, date), core.notify_forget_run(text, date),
  core.notify_trip(text), core.notify_den_partners(text), core.notify_people() from public, anon, authenticated;
grant execute on function core.notify_prefs_for(uuid[]), core.notify_prefs_set(uuid, text[], smallint, smallint, text),
  core.notify_hold(jsonb), core.notify_take_due(integer), core.notify_take_events(integer), core.notify_once(text, date), core.notify_forget_run(text, date),
  core.notify_trip(text), core.notify_den_partners(text), core.notify_people() to service_role;

revoke execute on all functions in schema notify from public, anon, authenticated;
grant execute on function notify.tidy() to service_role;

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('notify-tidy', '41 9 * * *', 'select notify.tidy()');
  end if;
end $$;
