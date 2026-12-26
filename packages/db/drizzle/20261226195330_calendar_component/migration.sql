-- Calendar becomes the bundled component `calendar`. Its tables move into the component's schema
-- unchanged (same rows, ids, constraints, indexes and grants), every workspace's whether it used
-- the calendar or not, and so does what core kept for it elsewhere: the feed token hashes of
-- `user_profiles`, the reminders the job queue held and the reminders already sent. The tables
-- made here are those of the component's first migration, which the adoption at start records as
-- applied with its real hash; the adoption also decides whether the component starts enabled.
CREATE SCHEMA IF NOT EXISTS "component_calendar";--> statement-breakpoint
ALTER TABLE "calendars" SET SCHEMA "component_calendar";--> statement-breakpoint
ALTER TABLE "events" SET SCHEMA "component_calendar";--> statement-breakpoint
ALTER TABLE "event_attendees" SET SCHEMA "component_calendar";--> statement-breakpoint
ALTER TABLE "event_reminders" SET SCHEMA "component_calendar";--> statement-breakpoint
CREATE TABLE "component_calendar"."feed_tokens" (
  user_id uuid not null,
  token_hash text not null,
  created_at timestamp with time zone default now() not null,
  constraint feed_tokens_pkey primary key (user_id),
  constraint feed_tokens_token_hash_key unique (token_hash),
  constraint feed_tokens_user_id_user_id_fkey foreign key (user_id) references public."user" (id) on delete cascade
);--> statement-breakpoint
INSERT INTO "component_calendar"."feed_tokens" (user_id, token_hash)
  SELECT user_id, ical_token_hash FROM "user_profiles" WHERE ical_token_hash IS NOT NULL;--> statement-breakpoint
ALTER TABLE "user_profiles" DROP COLUMN "ical_token_hash";--> statement-breakpoint
CREATE TABLE "component_calendar"."pending_reminders" (
  event_id uuid not null,
  starts_at timestamp with time zone not null,
  minutes_before integer not null,
  constraint pending_reminders_pkey primary key (event_id, minutes_before, starts_at),
  constraint pending_reminders_event_id_events_id_fkey foreign key (event_id) references "component_calendar".events (id) on delete cascade
);--> statement-breakpoint
-- The reminders queued for the built-in calendar: kept for the component to schedule again, and
-- taken off the queue, so none runs twice and none is lost. The queue's schema exists once the
-- server has started; a database that never ran one has nothing queued.
DO $$
BEGIN
  IF to_regclass('pgboss.job') IS NOT NULL THEN
    WITH queued AS MATERIALIZED (
      SELECT j.data FROM pgboss.job j
      WHERE j.name = 'calendar.reminder' AND j.state IN ('created', 'retry', 'active')
    )
    INSERT INTO "component_calendar"."pending_reminders" (event_id, starts_at, minutes_before)
      SELECT DISTINCT (q.data ->> 'eventId')::uuid, (q.data ->> 'startsAt')::timestamptz,
        (q.data ->> 'minutesBefore')::integer
      FROM queued q
      WHERE EXISTS (SELECT 1 FROM "component_calendar".events e WHERE e.id = (q.data ->> 'eventId')::uuid)
      ON CONFLICT DO NOTHING;
    DELETE FROM pgboss.job WHERE name = 'calendar.reminder';
  END IF;
END
$$;--> statement-breakpoint
CREATE TABLE "component_calendar"."reminders_sent" (
  event_id uuid not null,
  starts_at timestamp with time zone not null,
  minutes_before integer not null,
  user_id uuid not null,
  sent_at timestamp with time zone default now() not null,
  constraint reminders_sent_pkey primary key (event_id, starts_at, minutes_before, user_id),
  constraint reminders_sent_event_id_events_id_fkey foreign key (event_id) references "component_calendar".events (id) on delete cascade
);--> statement-breakpoint
-- Reminders already sent, read back from their notifications' group keys
-- (`event_reminder:<event>:<start in ms>:<minutes>`), so a reminder run again sends nothing.
WITH reminded AS MATERIALIZED (
  SELECT n.user_id, n.created_at, n.group_key FROM "notifications" n
  WHERE n.kind = 'event_reminder'
    AND n.group_key ~ '^event_reminder:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9]{1,15}:[0-9]{1,5}$'
), keyed AS MATERIALIZED (
  SELECT r.user_id, r.created_at, split_part(r.group_key, ':', 2)::uuid AS event_id,
    'epoch'::timestamptz + split_part(r.group_key, ':', 3)::bigint * interval '1 millisecond' AS starts_at,
    split_part(r.group_key, ':', 4)::integer AS minutes_before
  FROM reminded r
)
INSERT INTO "component_calendar"."reminders_sent" (event_id, starts_at, minutes_before, user_id, sent_at)
  SELECT DISTINCT ON (k.event_id, k.starts_at, k.minutes_before, k.user_id)
    k.event_id, k.starts_at, k.minutes_before, k.user_id, k.created_at
  FROM keyed k
  WHERE EXISTS (SELECT 1 FROM "component_calendar".events e WHERE e.id = k.event_id)
  ORDER BY k.event_id, k.starts_at, k.minutes_before, k.user_id, k.created_at;--> statement-breakpoint
GRANT USAGE ON SCHEMA "component_calendar" TO audit_app;
