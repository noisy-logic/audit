-- Mail accounts, their folders and messages, drafts and the outbox. Every row belongs to one
-- account, and every account to one person; removing the account removes all of it.

create table accounts (
  id uuid primary key,
  user_id text not null,
  email text not null,
  display_name text not null default '',
  username text not null,
  auth_kind text not null check (auth_kind in ('password')),
  imap_host text not null,
  imap_port integer not null check (imap_port in (993, 143)),
  smtp_host text not null,
  smtp_port integer not null check (smtp_port in (465, 587)),
  sent_copy text not null check (sent_copy in ('append', 'provider')),
  -- ok | auth_failed | unreachable | tls_failed | host_not_allowed
  state text not null default 'ok',
  last_error text,
  last_sync_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, email)
);

create index accounts_user on accounts (user_id);

create table folders (
  id uuid primary key,
  account_id uuid not null references accounts (id) on delete cascade,
  path text not null,
  name text not null,
  delimiter text,
  -- inbox | sent | drafts | trash | junk | archive | all | flagged, or null
  role text,
  selectable boolean not null default true,
  uidvalidity bigint,
  -- Highest UID stored from the top of the folder; new mail is above it.
  top_uid bigint not null default 0,
  -- Lowest UID fetched so far; older mail below it loads on demand.
  low_uid bigint,
  highest_modseq numeric(20),
  initial_done boolean not null default false,
  history_complete boolean not null default false,
  unique (account_id, path)
);

create table messages (
  id uuid primary key,
  account_id uuid not null references accounts (id) on delete cascade,
  folder_id uuid not null references folders (id) on delete cascade,
  -- Null while a local move waits for the server to assign the new UID.
  uid bigint,
  modseq numeric(20),
  message_id text,
  in_reply_to text,
  refs text[] not null default '{}',
  thread_id uuid not null,
  subject text not null default '',
  base_subject text not null default '',
  from_name text not null default '',
  from_address text not null default '',
  -- { to, cc, bcc, replyTo }: arrays of { name, address }
  recipients jsonb not null default '{}',
  sent_at timestamptz,
  received_at timestamptz not null,
  size integer not null default 0,
  seen boolean not null default false,
  flagged boolean not null default false,
  answered boolean not null default false,
  draft boolean not null default false,
  has_attachments boolean not null default false,
  snippet text not null default '',
  body_fetched boolean not null default false,
  body_text text,
  body_html text,
  search tsvector generated always as (
    setweight(to_tsvector('simple', subject), 'A') ||
    setweight(to_tsvector('simple', from_name || ' ' || from_address), 'B') ||
    setweight(to_tsvector('simple', coalesce(body_text, snippet)), 'C')
  ) stored,
  unique (folder_id, uid)
);

create index messages_folder_time on messages (folder_id, received_at desc, id desc);
create index messages_thread on messages (account_id, thread_id);
create index messages_message_id on messages (account_id, message_id);
create index messages_refs on messages using gin (refs);
create index messages_base_subject on messages (account_id, base_subject, received_at desc);
create index messages_search on messages using gin (search);

create table attachments (
  id uuid primary key,
  message_id uuid not null references messages (id) on delete cascade,
  -- IMAP body part, such as 2 or 1.2
  part text not null,
  filename text not null default '',
  mime_type text not null default 'application/octet-stream',
  size integer not null default 0,
  content_id text,
  inline boolean not null default false
);

create index attachments_message on attachments (message_id);

-- Actions applied locally and not yet on the server, in order. A message's UIDs are those of the
-- folder at `uidvalidity`; after a UIDVALIDITY change the action no longer applies and is dropped.
create table pending_actions (
  id bigserial primary key,
  account_id uuid not null references accounts (id) on delete cascade,
  folder_path text not null,
  uidvalidity bigint not null,
  uids bigint[] not null,
  -- flags: { add: [], remove: [] } | move: { target, messageIds } | expunge: {}
  kind text not null check (kind in ('flags', 'move', 'expunge')),
  data jsonb not null default '{}',
  created_at timestamptz not null default now()
);

create index pending_actions_account on pending_actions (account_id, id);

create table drafts (
  id uuid primary key,
  account_id uuid not null references accounts (id) on delete cascade,
  -- draft | queued (waiting out the undo window) | sending | sent | failed
  state text not null default 'draft' check (state in ('draft', 'queued', 'sending', 'sent', 'failed')),
  to_addresses jsonb not null default '[]',
  cc_addresses jsonb not null default '[]',
  bcc_addresses jsonb not null default '[]',
  subject text not null default '',
  body_text text not null default '',
  body_html text,
  -- reply | reply_all | forward, with the message it answers
  compose_mode text check (compose_mode in ('reply', 'reply_all', 'forward')),
  source_message_id uuid references messages (id) on delete set null,
  in_reply_to text,
  refs text[] not null default '{}',
  -- The Message-ID header, fixed when the draft is created so a retried send is the same message.
  message_id text not null,
  send_at timestamptz,
  lease_until timestamptz,
  attempts integer not null default 0,
  smtp_accepted_at timestamptz,
  sent_copy_done boolean not null default false,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index drafts_account on drafts (account_id, updated_at desc);

create table draft_attachments (
  id uuid primary key,
  draft_id uuid not null references drafts (id) on delete cascade,
  filename text not null,
  mime_type text not null,
  size integer not null,
  content bytea not null
);

create index draft_attachments_draft on draft_attachments (draft_id);
