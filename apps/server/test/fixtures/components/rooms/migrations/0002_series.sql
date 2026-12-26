-- A booking may repeat: its occurrences name their series, and its note is rich text.
alter table bookings add column series_id uuid references bookings (item_id) on delete cascade;
alter table bookings add column note jsonb;
