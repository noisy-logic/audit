-- Each tracked item gets an id of its own, so the task screen can name an item to remove or share
-- without its host, repository and number, which someone who may not see it must not learn.
alter table tracked add column id uuid not null default gen_random_uuid();
create unique index tracked_id on tracked (id);
