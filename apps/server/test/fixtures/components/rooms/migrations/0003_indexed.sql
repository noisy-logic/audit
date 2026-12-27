-- What Rooms heard of items indexed anywhere in the workspace (`ItemsIndexed`), as an assistant
-- keeping its own index of item text would.
create table indexed_items (
  id bigserial primary key,
  event_id text not null,
  reason text not null,
  item_id uuid not null,
  item_type text not null,
  unique (event_id, item_id)
);
