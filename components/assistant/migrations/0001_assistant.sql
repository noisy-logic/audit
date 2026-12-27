-- The assistant's tables, named as the built-in assistant had them in core (`ai_*`, `embeddings`),
-- so the move of an upgraded workspace is `alter table … set schema component_assistant` and this
-- file is then recorded as applied. What differs from core's, for that move to make equal:
--   * `ai_providers` keeps no key: keys are the component's secrets (`provider.<id>`); only the
--     last four characters stay here (`key_ciphertext` and `key_nonce` are dropped after the keys
--     are re-sealed into `component_secrets`).
--   * `ai_proposals` names the items a proposal touches (`subjects`) and keeps the error of one
--     that failed in `result`.
--   * `ai_digests` holds the projects' digest switch, which core kept on `projects.ai_digest` and
--     `projects.ai_digest_enabled_by`, with the delegation that lets the digest post as them and
--     the channel they chose (core posted to the project's channel: copy that one over).
--   * `ai_reembeds` holds the latest request to embed everything again and when it ran, which
--     core read from its audit entries (`ai.reembed_requested`, `ai.reembedded`).
--   * `ai_upkeep` (who has doc upkeep on) and `ai_upkeep_suggestions` (passages already suggested,
--     which core kept in `comments.ai`) are new.
--
-- Rows go with their person and their item: the keys to core's tables cascade as they did.

create table ai_providers (
  id uuid default uuidv7() not null,
  kind text not null,
  name text not null,
  base_url text default ''::text not null,
  key_last4 text,
  chat_model text not null,
  embedding_model text default ''::text not null,
  embedding_dimensions integer default 0 not null,
  status text default 'untested'::text not null,
  last_tested_at timestamp with time zone,
  last_test_error text,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint ai_providers_pkey primary key (id),
  constraint ai_providers_kind_check check ((kind = any (array['openai'::text, 'anthropic'::text, 'google'::text, 'openrouter'::text, 'openai_compatible'::text]))),
  constraint ai_providers_status_check check ((status = any (array['untested'::text, 'ok'::text, 'failed'::text]))),
  constraint ai_providers_dimensions_check check (((embedding_dimensions >= 0) and (embedding_dimensions <= 4000)))
);

-- One row: the workspace's switch, its providers, who may use it and its limits.
create table ai_settings (
  id integer default 1 not null,
  enabled boolean default false not null,
  default_provider_id uuid,
  embedding_provider_id uuid,
  allowed_roles text[] default '{owner,admin,member}'::text[] not null,
  monthly_token_budget integer,
  conversation_retention_days integer default 90 not null,
  features jsonb default '{}'::jsonb not null,
  generative_ui boolean default true not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint ai_settings_pkey primary key (id),
  constraint ai_settings_singleton check ((id = 1)),
  constraint ai_settings_budget_check check (((monthly_token_budget is null) or (monthly_token_budget >= 0))),
  constraint ai_settings_retention_check check ((conversation_retention_days >= 1)),
  constraint ai_settings_default_provider_id_ai_providers_id_fkey foreign key (default_provider_id) references ai_providers (id) on delete set null,
  constraint ai_settings_embedding_provider_id_ai_providers_id_fkey foreign key (embedding_provider_id) references ai_providers (id) on delete set null
);

create table ai_user_preferences (
  user_id uuid not null,
  auto_approve_tools text[] default '{}'::text[] not null,
  generative_ui boolean default true not null,
  updated_at timestamp with time zone default now() not null,
  constraint ai_user_preferences_pkey primary key (user_id),
  constraint ai_user_preferences_user_id_user_id_fkey foreign key (user_id) references public."user" (id) on delete cascade
);

create table ai_conversations (
  id uuid default uuidv7() not null,
  user_id uuid not null,
  title text default ''::text not null,
  context_entity_id uuid,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint ai_conversations_pkey primary key (id),
  constraint ai_conversations_user_id_user_id_fkey foreign key (user_id) references public."user" (id) on delete cascade,
  constraint ai_conversations_context_entity_id_entities_id_fkey foreign key (context_entity_id) references public.entities (id) on delete set null
);
create index ai_conversations_user_idx on ai_conversations using btree (user_id, updated_at desc nulls last);
create index ai_conversations_updated_idx on ai_conversations using btree (updated_at);

create table ai_messages (
  id uuid default uuidv7() not null,
  conversation_id uuid not null,
  role text not null,
  parts jsonb default '[]'::jsonb not null,
  created_at timestamp with time zone default now() not null,
  constraint ai_messages_pkey primary key (id),
  constraint ai_messages_role_check check ((role = any (array['user'::text, 'assistant'::text, 'tool'::text]))),
  constraint ai_messages_conversation_id_ai_conversations_id_fkey foreign key (conversation_id) references ai_conversations (id) on delete cascade
);
create index ai_messages_conversation_idx on ai_messages using btree (conversation_id, created_at);

create table ai_proposals (
  id uuid default uuidv7() not null,
  user_id uuid not null,
  conversation_id uuid,
  command text not null,
  input jsonb default '{}'::jsonb not null,
  preview jsonb default '{}'::jsonb not null,
  status text default 'pending'::text not null,
  result jsonb,
  subjects uuid[] default '{}'::uuid[] not null,
  expires_at timestamp with time zone not null,
  decided_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  constraint ai_proposals_pkey primary key (id),
  constraint ai_proposals_status_check check ((status = any (array['pending'::text, 'approved'::text, 'rejected'::text, 'expired'::text, 'failed'::text]))),
  constraint ai_proposals_user_id_user_id_fkey foreign key (user_id) references public."user" (id) on delete cascade,
  constraint ai_proposals_conversation_id_ai_conversations_id_fkey foreign key (conversation_id) references ai_conversations (id) on delete cascade
);
create index ai_proposals_user_idx on ai_proposals using btree (user_id, status, created_at desc nulls last);
create index ai_proposals_pending_expires_idx on ai_proposals using btree (expires_at) where (status = 'pending'::text);

-- One row per model call; the tokens feed each person's monthly budget.
create table ai_usage (
  id uuid default uuidv7() not null,
  user_id uuid,
  provider_id uuid,
  feature text not null,
  model text not null,
  input_tokens integer default 0 not null,
  output_tokens integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  constraint ai_usage_pkey primary key (id),
  constraint ai_usage_feature_check check ((feature = any (array['assistant'::text, 'semantic_search'::text, 'summaries'::text, 'doc_upkeep'::text, 'editor'::text, 'chat'::text, 'board'::text, 'calendar'::text, 'embedding'::text, 'connection_test'::text]))),
  constraint ai_usage_user_id_user_id_fkey foreign key (user_id) references public."user" (id) on delete set null,
  constraint ai_usage_provider_id_ai_providers_id_fkey foreign key (provider_id) references ai_providers (id) on delete set null
);
create index ai_usage_user_created_idx on ai_usage using btree (user_id, created_at);
create index ai_usage_created_idx on ai_usage using btree (created_at);

-- Chunks of the items' indexed text. The text is kept without a vector, so retrieval works by
-- words without an embedding model; `vector` and `model` are set once a chunk is embedded. The
-- dimension follows the embedding model: changing it empties the table and retypes the column.
create table embeddings (
  id uuid default uuidv7() not null,
  entity_id uuid not null,
  chunk integer default 0 not null,
  text text default ''::text not null,
  anchor text,
  heading text,
  model text,
  content_hash text not null,
  vector public.halfvec(1536),
  created_at timestamp with time zone default now() not null,
  constraint embeddings_pkey primary key (id),
  constraint embeddings_entity_id_entities_id_fkey foreign key (entity_id) references public.entities (id) on delete cascade
);
create unique index embeddings_entity_chunk_uniq on embeddings using btree (entity_id, chunk);
create index embeddings_vector_idx on embeddings using hnsw (vector public.halfvec_cosine_ops);

-- A project's weekly digest: on while a row exists, posted in the channel they chose as the person
-- who turned it on, through the delegation they gave.
create table ai_digests (
  project_id uuid not null,
  enabled_by uuid not null,
  delegation_id text not null,
  channel_id uuid not null,
  created_at timestamp with time zone default now() not null,
  constraint ai_digests_pkey primary key (project_id),
  constraint ai_digests_project_id_projects_id_fkey foreign key (project_id) references public.projects (id) on delete cascade,
  constraint ai_digests_enabled_by_user_id_fkey foreign key (enabled_by) references public."user" (id) on delete cascade,
  constraint ai_digests_channel_id_entities_id_fkey foreign key (channel_id) references public.entities (id) on delete cascade
);

-- One row: the latest request to embed everything again, and when its run queued the items.
create table ai_reembeds (
  id integer default 1 not null,
  requested_at timestamp with time zone not null,
  completed_at timestamp with time zone,
  queued integer,
  constraint ai_reembeds_pkey primary key (id),
  constraint ai_reembeds_singleton check ((id = 1))
);

-- Doc upkeep, per person: on while a row exists, reviewing their docs through the delegation they
-- gave. Core had no switch (it reviewed every doc for its author): nothing to move.
create table ai_upkeep (
  user_id uuid not null,
  delegation_id text not null,
  created_at timestamp with time zone default now() not null,
  constraint ai_upkeep_pkey primary key (user_id),
  constraint ai_upkeep_user_id_user_id_fkey foreign key (user_id) references public."user" (id) on delete cascade
);

-- The passages upkeep already suggested on a doc, with the comment that shows each in the doc: a
-- passage is suggested once. Core kept them on the comments (`comments.ai`, kind `doc_upkeep`):
-- copy each such comment's `ai->>'quote'` and id here.
create table ai_upkeep_suggestions (
  doc_id uuid not null,
  quote text not null,
  comment_id uuid,
  created_at timestamp with time zone default now() not null,
  constraint ai_upkeep_suggestions_pkey primary key (doc_id, quote),
  constraint ai_upkeep_suggestions_doc_id_entities_id_fkey foreign key (doc_id) references public.entities (id) on delete cascade,
  constraint ai_upkeep_suggestions_comment_id_entities_id_fkey foreign key (comment_id) references public.entities (id) on delete set null
);
