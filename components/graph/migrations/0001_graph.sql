-- The graph's saved layouts. The built-in graph kept nothing of its own: the core migration that
-- retired it makes this schema and this table, empty, in every workspace, and the adoption at start
-- records this file as applied (its hash checked); a workspace that purged the component and
-- installs it again runs it. Both must end in the same schema, so the core migration follows this
-- file exactly.
--
-- A layout is one person's: the filters of a graph (a project's or the workspace's) and where its
-- nodes were placed, by item id. It goes with its person and its project. Positions of items the
-- person may no longer read are never sent back; they are dropped when the layout is saved again.
create table layouts (
  id uuid default uuidv7() not null,
  user_id uuid not null,
  project_id uuid,
  name text not null,
  filters jsonb not null,
  positions jsonb not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint layouts_pkey primary key (id),
  constraint layouts_name_check check ((char_length(name) >= 1) and (char_length(name) <= 100)),
  constraint layouts_project_id_projects_id_fkey foreign key (project_id) references public.projects (id) on delete cascade,
  constraint layouts_user_id_user_id_fkey foreign key (user_id) references public."user" (id) on delete cascade
);
create index layouts_user_idx on layouts using btree (user_id, project_id);
