-- Tasks that track GitHub issues and pull requests. A person adds an item they can see with their
-- own GitHub account; the component then acts on the task for them, through the delegation they
-- gave, when the item changes.

-- The delegation each person gave for tracking.
create table trackers (
  user_id text primary key,
  delegation text not null
);

create table tracked (
  task_id text not null,
  host text not null,
  repository bigint not null,
  number integer not null,
  -- The address it was added by, for its card.
  url text not null,
  tracked_by text not null,
  added_at timestamptz not null default now(),
  -- What the tracker's own token saw last: open, closed or merged; null before the first look.
  state text,
  -- When GitHub says it last changed state, to tell it from a person's later move.
  changed_at timestamptz,
  -- Last seen title (its SHA-256, never the title) and assignees (GitHub ids), so a change (not a
  -- difference) is what the task follows.
  title_hash text,
  assignees text[],
  -- The tracker agreed that this item's title and assignees, read with their own token, may be
  -- written to the task for everyone who can see it. Public items follow without it.
  share boolean not null default false,
  primary key (task_id, host, repository, number)
);

create index tracked_item on tracked (host, repository, number);

create table task_tracking (
  task_id text primary key,
  -- The column (and its category) the task left on an automatic move, to go back on reopen.
  previous_column text,
  previous_category text,
  -- The column it was moved into last, and when.
  moved_to text,
  moved_at timestamptz,
  -- A person moved it themselves after that.
  manual_at timestamptz,
  paused_reason text,
  paused_at timestamptz
);

-- The category a project's chosen finishing column had when first used: if the column goes or
-- changes category, the first column of that category takes its place.
create table finish_columns (
  project_id text not null,
  column_id text not null,
  category text not null,
  primary key (project_id, column_id)
);

-- Issues and pull requests whose title or description name a task's key: offered on the task,
-- never tracked by themselves.
create table suggestions (
  task_key text not null,
  host text not null,
  repository bigint not null,
  number integer not null,
  url text not null,
  seen_at timestamptz not null default now(),
  dismissed boolean not null default false,
  primary key (task_key, host, repository, number)
);
