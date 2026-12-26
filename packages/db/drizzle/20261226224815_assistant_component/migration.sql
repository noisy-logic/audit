-- The assistant becomes the bundled component `assistant`. Its tables move into the component's
-- schema unchanged (same rows, ids, constraints, indexes and grants), every workspace's whether it
-- used the assistant or not, and so does what core kept for it elsewhere: the projects' digest
-- switches, the passages doc upkeep already suggested, the latest request to embed everything
-- again, the proposals' notifications and the digest messages' mark. The tables made here are
-- those of the component's first migration, which the adoption at start records as applied with
-- its real hash. Two things only code can move wait for the adoption in tables of their own, which
-- it empties and drops: the provider keys, sealed for core, are sealed again as the component's
-- secrets (never written in the clear); the digests get a delegation of the person who turned them
-- on, which needs the component's row.
CREATE SCHEMA IF NOT EXISTS "component_assistant";--> statement-breakpoint
ALTER TABLE "ai_providers" SET SCHEMA "component_assistant";--> statement-breakpoint
ALTER TABLE "ai_settings" SET SCHEMA "component_assistant";--> statement-breakpoint
ALTER TABLE "ai_user_preferences" SET SCHEMA "component_assistant";--> statement-breakpoint
ALTER TABLE "ai_conversations" SET SCHEMA "component_assistant";--> statement-breakpoint
ALTER TABLE "ai_messages" SET SCHEMA "component_assistant";--> statement-breakpoint
ALTER TABLE "ai_proposals" SET SCHEMA "component_assistant";--> statement-breakpoint
ALTER TABLE "ai_usage" SET SCHEMA "component_assistant";--> statement-breakpoint
ALTER TABLE "embeddings" SET SCHEMA "component_assistant";--> statement-breakpoint
-- Provider keys: kept sealed as core sealed them until the adoption seals them for the component.
CREATE TABLE "component_assistant"."moved_provider_keys" (
  provider_id uuid not null,
  key_ciphertext text not null,
  key_nonce text not null,
  constraint moved_provider_keys_pkey primary key (provider_id)
);--> statement-breakpoint
INSERT INTO "component_assistant"."moved_provider_keys" (provider_id, key_ciphertext, key_nonce)
  SELECT id, key_ciphertext, key_nonce FROM "component_assistant"."ai_providers"
  WHERE key_ciphertext IS NOT NULL AND key_nonce IS NOT NULL;--> statement-breakpoint
ALTER TABLE "component_assistant"."ai_providers" DROP CONSTRAINT "ai_providers_key_check";--> statement-breakpoint
ALTER TABLE "component_assistant"."ai_providers" DROP COLUMN "key_ciphertext";--> statement-breakpoint
ALTER TABLE "component_assistant"."ai_providers" DROP COLUMN "key_nonce";--> statement-breakpoint
-- Proposals name the items they touch; the ones made before name none, which masks nothing more
-- than core did (it checked the items again when they were accepted, as the component does).
ALTER TABLE "component_assistant"."ai_proposals" ADD COLUMN "subjects" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "component_assistant"."ai_proposals" DROP CONSTRAINT "ai_proposals_conversation_id_ai_conversations_id_fkey";--> statement-breakpoint
ALTER TABLE "component_assistant"."ai_proposals" ADD CONSTRAINT "ai_proposals_conversation_id_ai_conversations_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "component_assistant"."ai_conversations"("id") ON DELETE CASCADE;--> statement-breakpoint
CREATE TABLE "component_assistant"."ai_digests" (
  project_id uuid not null,
  enabled_by uuid not null,
  delegation_id text not null,
  channel_id uuid not null,
  created_at timestamp with time zone default now() not null,
  constraint ai_digests_pkey primary key (project_id),
  constraint ai_digests_project_id_projects_id_fkey foreign key (project_id) references public.projects (id) on delete cascade,
  constraint ai_digests_enabled_by_user_id_fkey foreign key (enabled_by) references public."user" (id) on delete cascade,
  constraint ai_digests_channel_id_entities_id_fkey foreign key (channel_id) references public.entities (id) on delete cascade
);--> statement-breakpoint
CREATE TABLE "component_assistant"."ai_reembeds" (
  id integer default 1 not null,
  requested_at timestamp with time zone not null,
  completed_at timestamp with time zone,
  queued integer,
  constraint ai_reembeds_pkey primary key (id),
  constraint ai_reembeds_singleton check ((id = 1))
);--> statement-breakpoint
CREATE TABLE "component_assistant"."ai_upkeep" (
  user_id uuid not null,
  delegation_id text not null,
  created_at timestamp with time zone default now() not null,
  constraint ai_upkeep_pkey primary key (user_id),
  constraint ai_upkeep_user_id_user_id_fkey foreign key (user_id) references public."user" (id) on delete cascade
);--> statement-breakpoint
CREATE TABLE "component_assistant"."ai_upkeep_suggestions" (
  doc_id uuid not null,
  quote text not null,
  comment_id uuid,
  created_at timestamp with time zone default now() not null,
  constraint ai_upkeep_suggestions_pkey primary key (doc_id, quote),
  constraint ai_upkeep_suggestions_doc_id_entities_id_fkey foreign key (doc_id) references public.entities (id) on delete cascade,
  constraint ai_upkeep_suggestions_comment_id_entities_id_fkey foreign key (comment_id) references public.entities (id) on delete set null
);--> statement-breakpoint
-- Digests: those with someone who turned them on and a channel to post in wait for their
-- delegation; the channel is the one core posted in, the project's first live public channel.
CREATE TABLE "component_assistant"."moved_digests" (
  project_id uuid not null,
  enabled_by uuid not null,
  channel_id uuid not null,
  constraint moved_digests_pkey primary key (project_id)
);--> statement-breakpoint
INSERT INTO "component_assistant"."moved_digests" (project_id, enabled_by, channel_id)
  SELECT p.id, p.ai_digest_enabled_by, (
    SELECT c.id FROM "channels" c JOIN "entities" ce ON ce.id = c.id
    WHERE c.project_id = p.id AND c.kind = 'public' AND ce.deleted_at IS NULL
    ORDER BY ce.created_at LIMIT 1)
  FROM "projects" p
  WHERE p.ai_digest AND p.ai_digest_enabled_by IS NOT NULL AND EXISTS (
    SELECT 1 FROM "channels" c JOIN "entities" ce ON ce.id = c.id
    WHERE c.project_id = p.id AND c.kind = 'public' AND ce.deleted_at IS NULL);--> statement-breakpoint
INSERT INTO "notification_kinds" ("kind", "component_id") VALUES
  ('assistant:proposal', 'assistant'),
  ('assistant:digest', 'assistant')
  ON CONFLICT DO NOTHING;--> statement-breakpoint
-- A digest with nowhere to post (core skipped it every week) stops, and its person hears why.
INSERT INTO "notifications" ("user_id", "kind", "payload", "group_key")
  SELECT p.ai_digest_enabled_by, 'assistant:digest',
    jsonb_build_object('componentId', 'assistant',
      'title', left('The weekly digest of ' || p.name || ' stopped', 200),
      'body', 'The project has no public channel to post it in. Turn it on again in the project''s settings once it has one.',
      'path', '/'),
    'component:assistant:digest:' || p.id
  FROM "projects" p
  WHERE p.ai_digest AND p.ai_digest_enabled_by IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "component_assistant"."moved_digests" m WHERE m.project_id = p.id);--> statement-breakpoint
ALTER TABLE "projects" DROP CONSTRAINT "projects_ai_digest_enabled_by_user_id_fkey";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "ai_digest";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "ai_digest_enabled_by";--> statement-breakpoint
-- Doc upkeep: the passages already suggested are never suggested again; the comments showing them
-- are the assistant's.
INSERT INTO "component_assistant"."ai_upkeep_suggestions" (doc_id, quote, comment_id, created_at)
  SELECT DISTINCT ON (c.target_id, c.ai ->> 'quote') c.target_id, c.ai ->> 'quote', c.id, ce.created_at
  FROM "comments" c JOIN "entities" ce ON ce.id = c.id
  WHERE c.ai ->> 'kind' = 'doc_upkeep' AND coalesce(c.ai ->> 'quote', '') <> ''
    AND EXISTS (SELECT 1 FROM "entities" d WHERE d.id = c.target_id)
  ORDER BY c.target_id, c.ai ->> 'quote', ce.created_at;--> statement-breakpoint
UPDATE "comments" SET "assisted_by" = 'assistant' WHERE "ai" IS NOT NULL AND "assisted_by" IS NULL;--> statement-breakpoint
ALTER TABLE "comments" DROP COLUMN "ai";--> statement-breakpoint
-- Weekly digests core posted are the assistant's, written for their author.
UPDATE "messages" SET "assisted_by" = 'assistant' WHERE "generated_by" IS NOT NULL AND "assisted_by" IS NULL;--> statement-breakpoint
ALTER TABLE "messages" DROP COLUMN "generated_by";--> statement-breakpoint
-- The latest request to embed everything again, which core read from its audit entries.
INSERT INTO "component_assistant"."ai_reembeds" (id, requested_at, completed_at, queued)
  SELECT 1, r.at, d.at, (d.meta -> 'details' ->> 'count')::integer
  FROM (SELECT t.at FROM "trail_events" t WHERE t.action = 'ai.reembed_requested'
        ORDER BY t.seq DESC LIMIT 1) r
  LEFT JOIN LATERAL (SELECT t.at, t.meta FROM "trail_events" t
        WHERE t.action = 'ai.reembedded' AND t.at >= r.at ORDER BY t.seq DESC LIMIT 1) d ON true;--> statement-breakpoint
-- Proposal notifications become the component's kind, as it writes them.
UPDATE "notifications" SET "kind" = 'assistant:proposal',
  "payload" = jsonb_build_object('componentId', 'assistant',
    'title', left(coalesce("payload" ->> 'summary', 'A change the assistant proposes'), 200),
    'path', '/proposals/' || coalesce("payload" ->> 'proposalId', '')),
  "group_key" = 'component:assistant:proposal:' || coalesce("payload" ->> 'proposalId', "id"::text)
  WHERE "kind" = 'ai_proposal';--> statement-breakpoint
UPDATE "notification_prefs" SET "kind" = 'assistant:proposal' WHERE "kind" = 'ai_proposal';--> statement-breakpoint
DELETE FROM "notification_kinds" WHERE "kind" = 'ai_proposal';--> statement-breakpoint
-- Configuring AI is the component's permission (`assistant:configure`), granted by default as
-- core's was; core's goes from every role.
DELETE FROM "role_permissions" WHERE "permission" = 'ai.configure';--> statement-breakpoint
DELETE FROM "permissions" WHERE "id" = 'ai.configure';--> statement-breakpoint
-- Jobs core queued for its assistant: the component queues its own.
DO $$
BEGIN
  IF to_regclass('pgboss.job') IS NOT NULL THEN
    DELETE FROM pgboss.job WHERE name LIKE 'ai.%';
  END IF;
  IF to_regclass('pgboss.schedule') IS NOT NULL THEN
    DELETE FROM pgboss.schedule WHERE name LIKE 'ai.%';
  END IF;
END
$$;--> statement-breakpoint
GRANT USAGE ON SCHEMA "component_assistant" TO audit_app;
