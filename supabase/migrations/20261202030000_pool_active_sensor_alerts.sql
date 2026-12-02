-- "A sensor went quiet" alerts only for sensors that were in use.
--
-- A sensor turned off in the app's Settings (data.alive = false) never alerts,
-- and neither does one that was already long silent when the check first
-- noticed it (say, an old sensor switched back on that isn't transmitting):
-- the health check runs every 15 minutes and marks a sensor offline after 20
-- silent minutes, so a sensor that was really reporting is caught within the
-- hour. The offline event still goes into the sensor's history either way.

create or replace function pool.sensor_health() returns void
language plpgsql set search_path = '' as $$
declare r record; now_s bigint := extract(epoch from now())::bigint; silent bigint; status text;
begin
  for r in select household_id, id, data from pool.sensors where jsonb_typeof(data->'lastSeen') = 'number' loop
    silent := now_s - (r.data->>'lastSeen')::float8::bigint;
    status := coalesce(r.data->>'status', 'online');
    if silent > 20 * 60 and status <> 'offline' then
      update pool.sensors set data = data || '{"status": "offline"}' where household_id = r.household_id and id = r.id;
      insert into pool.sensor_events (household_id, ts, data) values (r.household_id, now_s, jsonb_build_object(
        'sensorId', r.id, 'event', 'offline', 'timestamp', to_char(to_timestamp(now_s) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.000"Z"'),
        'unix_timestamp', now_s, 'silent', silent, 'note', format('No data for %s min', round(silent / 60.0))));
    elsif silent <= 20 * 60 and status = 'offline' then
      update pool.sensors set data = data || '{"status": "online"}' where household_id = r.household_id and id = r.id;
      insert into pool.sensor_events (household_id, ts, data) values (r.household_id, now_s, jsonb_build_object(
        'sensorId', r.id, 'event', 'online', 'timestamp', to_char(to_timestamp(now_s) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.000"Z"'),
        'unix_timestamp', now_s));
    end if;
  end loop;
end $$;

create or replace function notify.on_pool() returns trigger
language plpgsql security definer set search_path = '' as $$
declare s jsonb;
begin
  begin
    if new.data ->> 'event' = 'offline' then
      select p.data into s from pool.sensors p where p.household_id = new.household_id and p.id = new.data ->> 'sensorId';
      if s is not null and coalesce(s ->> 'alive', 'true') <> 'false'
         and coalesce((new.data ->> 'silent')::bigint, 0) <= 2 * 3600 then
        insert into notify.events (app, kind, actor, ref) values ('pool', 'offline', null, jsonb_build_object(
          'household_id', new.household_id, 'sensor', new.data ->> 'sensorId', 'name', left(s ->> 'displayName', 60)));
      end if;
    end if;
  exception when others then null;
  end;
  return null;
end $$;
