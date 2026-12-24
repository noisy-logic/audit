-- Fixes from the security review.

-- When the account last changed state, so refused accounts are retried at a slow pace.
alter table accounts add column state_changed_at timestamptz not null default now();

-- A message keeps its place on the server (`folder_id`, `uid`) until the server moved it; the page
-- shows it where the person put it (`shown_folder_id`) and hides what they deleted meanwhile.
alter table messages add column shown_folder_id uuid references folders (id) on delete set null;
alter table messages add column hidden boolean not null default false;
-- Moved on a server that does not report new UIDs: the row waits, UID unknown, until a sync of
-- the target finds it by Message-ID.
alter table messages add column moved_at timestamptz;
alter table messages
  add column view_folder_id uuid generated always as (coalesce(shown_folder_id, folder_id)) stored;
create index messages_view_folder_time on messages (view_folder_id, received_at desc, id desc)
  where not hidden;

-- Text never holds NUL (Postgres refuses it), and the search vector covers a bounded prefix so it
-- stays under the 1 MB tsvector limit whatever arrives.
alter table messages drop column search;
alter table messages add column search tsvector generated always as (
  setweight(to_tsvector('simple', left(subject, 1000)), 'A') ||
  setweight(to_tsvector('simple', left(from_name || ' ' || from_address, 1000)), 'B') ||
  setweight(to_tsvector('simple', left(coalesce(body_text, snippet), 100000)), 'C')
) stored;
create index messages_search on messages using gin (search);

-- Pending actions name messages, and their place on the server is looked up when they are sent.
delete from pending_actions;
alter table pending_actions drop column folder_path;
alter table pending_actions drop column uidvalidity;
alter table pending_actions drop column uids;
alter table pending_actions add column message_ids uuid[] not null;
alter table pending_actions drop constraint pending_actions_kind_check;
alter table pending_actions add constraint pending_actions_kind_check
  check (kind in ('flags', 'move', 'delete'));

-- `unknown`: the connection failed after the message was handed over and Sent cannot tell whether
-- it went out; it is not sent again unless the person says so.
alter table drafts drop constraint drafts_state_check;
alter table drafts add constraint drafts_state_check
  check (state in ('draft', 'queued', 'sending', 'sent', 'failed', 'unknown'));
-- Recipients the SMTP server refused while accepting the others.
alter table drafts add column rejected text[] not null default '{}';
