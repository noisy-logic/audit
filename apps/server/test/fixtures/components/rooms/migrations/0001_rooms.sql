create table rooms (
  item_id uuid primary key,
  project_id uuid not null,
  title text not null,
  seats int not null,
  created_by uuid not null
);

create table bookings (
  item_id uuid primary key,
  room_id uuid not null references rooms (item_id),
  title text not null,
  day date not null,
  booked_by uuid not null
);

-- A standing booking: each night the room is booked for the next day, as the person who asked.
create table standing (
  delegation_id text primary key,
  user_id uuid not null,
  room_id uuid not null references rooms (item_id)
);

create table nightly_runs (
  id serial primary key,
  user_id uuid not null,
  outcome text not null
);
