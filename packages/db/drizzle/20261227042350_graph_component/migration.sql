-- The graph becomes the bundled component `graph`. The built-in graph read core's references,
-- tags and items and kept nothing of its own, so nothing moves: its schema is made here with the
-- table of its first migration (saved layouts), empty, every workspace's. The adoption at start
-- records that migration as applied with its real hash, and turns the component on where a
-- workspace exists (every set-up workspace had the graph). The table follows
-- `components/graph/migrations/0001_graph.sql` exactly, so a fresh and an upgraded schema are equal.
CREATE SCHEMA IF NOT EXISTS "component_graph";--> statement-breakpoint
CREATE TABLE "component_graph"."layouts" (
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
);--> statement-breakpoint
CREATE INDEX layouts_user_idx ON "component_graph"."layouts" USING btree (user_id, project_id);--> statement-breakpoint
GRANT USAGE ON SCHEMA "component_graph" TO audit_app;
