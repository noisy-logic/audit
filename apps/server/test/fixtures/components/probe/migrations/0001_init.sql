create table notes (
  id serial primary key,
  body text not null,
  author uuid not null,
  created_at timestamptz not null default now()
);

create table job_runs (
  id serial primary key,
  text text not null
);

create table seen_events (
  id serial primary key,
  type text not null,
  entity_id uuid
);

-- Shadows the app's own table: were the component's search path to leak into the app's pool,
-- the app would read this one.
create table notifications (id serial primary key, shadow boolean not null default true);
