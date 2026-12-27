-- Each event once, by its id: durable delivery is at least once.
create table seen (
  event_id text primary key,
  type text not null,
  entity_id uuid,
  title text
);

-- Where bookings are posted, and the delegation of the person who asked for it.
create table target (
  id int primary key default 1 check (id = 1),
  channel_id uuid not null,
  delegation_id text not null
);

create table demo (note text not null);
