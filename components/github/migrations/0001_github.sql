-- GitHub Apps registered through the manifest flow, their installations, the people who linked
-- their GitHub account, and the component's caches. Secrets (the app's key, client secret and
-- webhook secret, people's tokens) live sealed in the host's secrets, never in these tables.
--
-- Everything of a GitHub item (title, state, labels, people) is kept only in `cards`, the
-- content cache; core stores the address and the key.

create table apps (
  id uuid primary key,
  -- github.com or an Enterprise Server host name
  host text not null,
  app_id bigint not null,
  slug text not null,
  client_id text not null,
  owner_login text not null,
  owner_type text not null,
  html_url text not null,
  public boolean not null,
  created_by text not null,
  created_at timestamptz not null default now(),
  -- How events arrive: a verified webhook, the app's delivery log, or polling.
  last_webhook_at timestamptz,
  last_log_at timestamptz,
  -- The newest status code in the delivery log, for telling whether GitHub reaches us.
  last_log_status integer,
  last_poll_at timestamptz,
  last_error text,
  last_error_at timestamptz,
  unique (host, app_id)
);

-- One-time states of the browser flows: hashed, bound to the person and to a cookie of their
-- browser, single use, short lived.
create table states (
  hash text primary key,
  user_id text not null,
  browser text not null,
  purpose text not null check (purpose in ('manifest', 'install', 'connect')),
  host text not null,
  app uuid,
  owner text,
  public boolean not null default false,
  verifier text,
  -- The manifest flow: where the browser posts the manifest, and the manifest.
  target text,
  manifest text,
  expires_at timestamptz not null
);

create table installations (
  app uuid not null references apps (id) on delete cascade,
  id bigint not null,
  account_login text not null,
  account_id bigint not null,
  account_type text not null,
  suspended boolean not null default false,
  -- Null while only GitHub said it exists; an admin whose own token sees it confirms it.
  confirmed_by text,
  confirmed_at timestamptz,
  seen_at timestamptz not null default now(),
  primary key (app, id)
);

create table repositories (
  host text not null,
  id bigint not null,
  node_id text,
  owner text not null,
  name text not null,
  -- private or internal; null until known
  private boolean,
  app uuid references apps (id) on delete set null,
  installation bigint,
  checked_at timestamptz not null default now(),
  etag text,
  primary key (host, id)
);

-- Repositories looked up with an installation's token for people without an account, by id
-- (`@123`) or lower-case name, that were private or missing: not asked for again for a while.
create table lookups (
  host text not null,
  ref text not null,
  checked_at timestamptz not null,
  primary key (host, ref)
);

-- Every name a repository was known by, lower case: old addresses keep resolving after a rename
-- or a transfer.
create table repository_names (
  host text not null,
  full_name text not null,
  repository bigint not null,
  primary key (host, full_name)
);

-- An issue or pull request that moved to another repository, from its old place.
create table moved (
  host text not null,
  repository bigint not null,
  number integer not null,
  to_repository bigint not null,
  to_number integer not null,
  primary key (host, repository, number)
);

create table accounts (
  user_id text not null,
  app uuid not null references apps (id) on delete cascade,
  github_id bigint not null,
  login text not null,
  connected_at timestamptz not null default now(),
  -- Raised on each refresh and reconnect; new tokens are stored only if it did not move meanwhile.
  token_version integer not null default 0,
  -- A refresh or a reconnect in progress, taken and committed before GitHub is asked; another
  -- server waits for it rather than using the single-use refresh token as well.
  lease uuid,
  lease_until timestamptz,
  primary key (user_id, app),
  unique (app, github_id)
);

-- Grants whose revocation at GitHub failed (GitHub unreachable): the component's sealed copy of
-- the tokens stays until the sync job revokes them.
create table revocations (
  app uuid not null references apps (id) on delete cascade,
  user_id text not null,
  primary key (app, user_id)
);

-- What one person's own token said of a repository that is not known to be public: by id
-- (`@123`) or, for one not known here, by its lower-case name (`owner/name`). Kept whatever the
-- answer, so a repository they may not see and one that does not exist cost the same.
create table visibility (
  user_id text not null,
  host text not null,
  ref text not null,
  visible boolean not null,
  checked_at timestamptz not null,
  -- of a visible answer: the next look is a conditional request
  etag text,
  primary key (user_id, host, ref)
);

-- Raised each time answers about a host (`host:<name>`) or a person (`user:<id>`) are dropped: an
-- answer GitHub gave before is not stored after.
create table generations (
  scope text primary key,
  value bigint not null
);

-- The content cache: one card per key, fetched with the installation's token.
create table cards (
  key text primary key,
  host text not null,
  repository bigint not null,
  number integer,
  kind text not null,
  card jsonb,
  -- the card's thing does not exist (or the installation cannot read it)
  missing boolean not null default false,
  fetched_at timestamptz not null,
  stale boolean not null default false,
  -- When an event last marked it stale: a fetch that started before keeps it stale.
  marked_at timestamptz
);

create index cards_repository on cards (host, repository, number);

-- Webhook deliveries, from GitHub or read back from the delivery log, deduplicated by their id
-- only: GitHub sends identical bodies for events that happen again, and handlers only fetch again,
-- so a replayed body does nothing. The payload is dropped once handled.
create table deliveries (
  id text primary key,
  app uuid not null references apps (id) on delete cascade,
  event text not null,
  payload jsonb,
  source text not null check (source in ('webhook', 'log')),
  received_at timestamptz not null default now(),
  -- Taken by a run; a run that died leaves it to be taken again after a while.
  claimed_at timestamptz,
  attempts integer not null default 0,
  -- A failed delivery waits until then, with back-off, while the ones behind it go on.
  retry_at timestamptz,
  processed_at timestamptz,
  error text
);

create index deliveries_pending on deliveries (received_at) where processed_at is null;

-- Polling for servers GitHub cannot reach and whose delivery log cannot be read either.
create table polls (
  host text not null,
  repository bigint not null,
  etag text,
  since timestamptz,
  polled_at timestamptz,
  primary key (host, repository)
);
