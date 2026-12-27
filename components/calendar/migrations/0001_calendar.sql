-- Calendar's tables as the built-in calendar left them. An upgraded workspace gets them from the
-- core migration that moved them into this schema, and this file is recorded as already applied
-- (its hash checked); a workspace that purged the component and installs it again runs it. Both
-- must end in the same schema, so names and definitions here follow the moved tables exactly.
--
-- Calendars and events are core items (their id is an `entities` row), so their rows go when core
-- purges the item: the keys to core's tables cascade as they always did.

create table calendars (
  id uuid not null,
  project_id uuid,
  owner_user_id uuid,
  team_id uuid,
  name text not null,
  color text not null,
  constraint calendars_pkey primary key (id),
  constraint calendars_color_check check ((color ~ '^#[0-9a-fA-F]{6}$'::text)),
  constraint calendars_one_owner_check check ((((((project_id is not null))::integer + ((owner_user_id is not null))::integer) + ((team_id is not null))::integer) = 1)),
  constraint calendars_id_entities_id_fkey foreign key (id) references public.entities (id) on delete cascade,
  constraint calendars_owner_user_id_user_id_fkey foreign key (owner_user_id) references public."user" (id) on delete cascade,
  constraint calendars_project_id_projects_id_fkey foreign key (project_id) references public.projects (id) on delete cascade,
  constraint calendars_team_id_teams_id_fkey foreign key (team_id) references public.teams (id) on delete cascade
);
create index calendars_project_idx on calendars using btree (project_id);

-- One row per event or edited occurrence. A series has `rrule` and no `recurrence_parent_id`; an
-- edited occurrence names its series and the start it replaces (`original_start`); `exdates` lists
-- the deleted starts of a series.
create table events (
  id uuid not null,
  calendar_id uuid not null,
  starts_at timestamp with time zone not null,
  ends_at timestamp with time zone not null,
  all_day boolean default false not null,
  timezone text not null,
  rrule text,
  exdates timestamp with time zone[] default '{}'::timestamp with time zone[] not null,
  recurrence_parent_id uuid,
  original_start timestamp with time zone,
  location text default ''::text not null,
  description jsonb,
  constraint events_pkey primary key (id),
  constraint events_override_check check (((recurrence_parent_id is null) = (original_start is null))),
  constraint events_range_check check ((ends_at >= starts_at)),
  constraint events_calendar_id_calendars_id_fkey foreign key (calendar_id) references calendars (id) on delete cascade,
  constraint events_id_entities_id_fkey foreign key (id) references public.entities (id) on delete cascade,
  constraint events_recurrence_parent_id_events_id_fkey foreign key (recurrence_parent_id) references events (id) on delete cascade
);
create index events_calendar_idx on events using btree (calendar_id, starts_at);
create index events_parent_idx on events using btree (recurrence_parent_id);

create table event_attendees (
  event_id uuid not null,
  principal_type text not null,
  principal_id uuid not null,
  response text default 'needs_action'::text not null,
  constraint event_attendees_pkey primary key (event_id, principal_type, principal_id),
  constraint event_attendees_response_check check ((response = any (array['needs_action'::text, 'accepted'::text, 'declined'::text, 'tentative'::text]))),
  constraint event_attendees_type_check check ((principal_type = any (array['user'::text, 'team'::text]))),
  constraint event_attendees_event_id_events_id_fkey foreign key (event_id) references events (id) on delete cascade
);
create index event_attendees_principal_idx on event_attendees using btree (principal_type, principal_id);

create table event_reminders (
  event_id uuid not null,
  minutes_before integer not null,
  constraint event_reminders_pkey primary key (event_id, minutes_before),
  constraint event_reminders_minutes_check check (((minutes_before >= 0) and (minutes_before <= 10080))),
  constraint event_reminders_event_id_events_id_fkey foreign key (event_id) references events (id) on delete cascade
);

-- A person's feed address: only the hash of its token is kept.
create table feed_tokens (
  user_id uuid not null,
  token_hash text not null,
  created_at timestamp with time zone default now() not null,
  constraint feed_tokens_pkey primary key (user_id),
  constraint feed_tokens_token_hash_key unique (token_hash),
  constraint feed_tokens_user_id_user_id_fkey foreign key (user_id) references public."user" (id) on delete cascade
);

-- Reminders the built-in calendar had queued when it was moved: the component queues each again
-- when it starts, then deletes it.
create table pending_reminders (
  event_id uuid not null,
  starts_at timestamp with time zone not null,
  minutes_before integer not null,
  constraint pending_reminders_pkey primary key (event_id, minutes_before, starts_at),
  constraint pending_reminders_event_id_events_id_fkey foreign key (event_id) references events (id) on delete cascade
);

-- Who was reminded of which occurrence: a reminder that runs again (a retry, a reschedule) reminds
-- nobody twice.
create table reminders_sent (
  event_id uuid not null,
  starts_at timestamp with time zone not null,
  minutes_before integer not null,
  user_id uuid not null,
  sent_at timestamp with time zone default now() not null,
  constraint reminders_sent_pkey primary key (event_id, starts_at, minutes_before, user_id),
  constraint reminders_sent_event_id_events_id_fkey foreign key (event_id) references events (id) on delete cascade
);
