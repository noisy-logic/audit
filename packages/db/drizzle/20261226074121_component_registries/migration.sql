CREATE TABLE "entity_types" (
	"type" text PRIMARY KEY,
	"component_id" text,
	"container" boolean DEFAULT false NOT NULL,
	"linkable" boolean DEFAULT true NOT NULL,
	"searchable" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_kinds" (
	"kind" text PRIMARY KEY,
	"component_id" text
);
--> statement-breakpoint
-- The core registry. `calendar` and `event` keep their names and are owned by the calendar component,
-- which is not extracted yet: with no `components` row they stay visible. `folder` is registered as an
-- item for the doc folders to come; nothing uses it yet.
INSERT INTO "entity_types" ("type", "component_id", "container") VALUES
	('user', NULL, false),
	('team', NULL, false),
	('project', NULL, true),
	('board', NULL, true),
	('task', NULL, false),
	('doc', NULL, false),
	('comment', NULL, false),
	('channel', NULL, true),
	('message', NULL, false),
	('calendar', 'calendar', true),
	('event', 'calendar', false),
	('file', NULL, false),
	('space', NULL, true),
	('folder', NULL, false);--> statement-breakpoint
INSERT INTO "notification_kinds" ("kind", "component_id") VALUES
	('task_due_soon', NULL),
	('task_overdue', NULL),
	('task_assigned', NULL),
	('mention', NULL),
	('doc_review_due', NULL),
	('direct_message', NULL),
	('thread_reply', NULL),
	('task_unassigned', NULL),
	('task_changed', NULL),
	('comment_added', NULL),
	('invite_accepted', NULL),
	('event_invited', 'calendar'),
	('event_changed', 'calendar'),
	('event_reminder', 'calendar'),
	('ai_proposal', 'assistant'),
	('component', NULL);--> statement-breakpoint
ALTER TABLE "entities" DROP CONSTRAINT "entities_type_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_check";--> statement-breakpoint
ALTER TABLE "notification_prefs" DROP CONSTRAINT "notification_prefs_kind_check";--> statement-breakpoint
ALTER TABLE "entities" ADD COLUMN "is_container" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "references" ADD COLUMN "target_key" text;--> statement-breakpoint
DROP INDEX "references_source_target_kind_uq";--> statement-breakpoint
CREATE UNIQUE INDEX "references_source_target_kind_uq" ON "references" ("source_id",coalesce("target_id"::text, "target_key", "target_title"),"kind",coalesce("target_anchor", ''));--> statement-breakpoint
CREATE INDEX "references_target_key_idx" ON "references" ("target_key") WHERE "target_key" is not null;--> statement-breakpoint
ALTER TABLE "entities" ADD CONSTRAINT "entities_type_entity_types_type_fkey" FOREIGN KEY ("type") REFERENCES "entity_types"("type") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD CONSTRAINT "notification_prefs_kind_notification_kinds_kind_fkey" FOREIGN KEY ("kind") REFERENCES "notification_kinds"("kind") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_notification_kinds_kind_fkey" FOREIGN KEY ("kind") REFERENCES "notification_kinds"("kind") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "references" DROP CONSTRAINT "references_kind_check", ADD CONSTRAINT "references_kind_check" CHECK ("kind" in ('mention', 'link', 'embed', 'blocks', 'relates', 'duplicates', 'scheduled_for', 'wikilink', 'tag', 'external'));--> statement-breakpoint
ALTER TABLE "references" DROP CONSTRAINT "references_target_check", ADD CONSTRAINT "references_target_check" CHECK (case when "kind" = 'external'
        then "target_key" is not null and "target_id" is null and "target_title" is null
        else "target_key" is null and ("target_id" is not null or "target_title" is not null) end);--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_entity_check", ADD CONSTRAINT "notifications_entity_check" CHECK (case when "kind" = 'component' then "entity_id" is null
        when strpos("kind", ':') > 0 then true
        else "entity_id" is not null end);--> statement-breakpoint
-- A type's `container` decides where grants are materialised and where access paths stop, so it may
-- not change while entities of that type exist: their paths and `container_access` rows would lie.
CREATE FUNCTION "entity_types_container_fixed"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.container IS DISTINCT FROM OLD.container AND EXISTS (SELECT 1 FROM entities e WHERE e.type = OLD.type) THEN
    RAISE EXCEPTION 'entity type % is in use: whether it is a container cannot change', OLD.type
      USING ERRCODE = 'check_violation', CONSTRAINT = 'entity_types_container_fixed';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "entity_types_container_fixed" BEFORE UPDATE OF "container" ON "entity_types" FOR EACH ROW EXECUTE FUNCTION "entity_types_container_fixed"();--> statement-breakpoint
-- `entities.is_container` copies the registry on insert and on a change of type (whatever the
-- statement wrote), so the access checks and the path triggers read the row alone. The insert
-- trigger sets it before computing the access path, which depends on it.
CREATE OR REPLACE FUNCTION "entities_access_path_on_insert"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.is_container := coalesce((SELECT t.container FROM entity_types t WHERE t.type = NEW.type), false);
  IF NEW.restricted OR NEW.is_container OR NEW.parent_id IS NULL THEN
    NEW.access_path := ARRAY[NEW.id];
  ELSE
    NEW.access_path := ARRAY[NEW.id] || coalesce((SELECT p.access_path FROM entities p WHERE p.id = NEW.parent_id), '{}');
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE FUNCTION "entities_is_container_on_update"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.is_container := coalesce((SELECT t.container FROM entity_types t WHERE t.type = NEW.type), false);
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "entities_is_container_update" BEFORE UPDATE OF "type", "is_container" ON "entities" FOR EACH ROW EXECUTE FUNCTION "entities_is_container_on_update"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "entities_access_path_refresh"(root_id uuid) RETURNS void LANGUAGE sql AS $$
  WITH RECURSIVE tree AS (
    SELECT r.id,
      CASE WHEN r.restricted OR r.is_container OR r.parent_id IS NULL
        THEN ARRAY[r.id]
        ELSE ARRAY[r.id] || coalesce((SELECT p.access_path FROM entities p WHERE p.id = r.parent_id), '{}')
      END AS path
    FROM entities r WHERE r.id = root_id
    UNION ALL
    SELECT c.id,
      CASE WHEN c.restricted OR c.is_container
        THEN ARRAY[c.id]
        ELSE ARRAY[c.id] || t.path
      END
    FROM tree t JOIN entities c ON c.parent_id = t.id
  ) CYCLE id SET is_cycle USING visited
  UPDATE entities e SET access_path = tree.path FROM tree WHERE e.id = tree.id AND NOT tree.is_cycle;
$$;--> statement-breakpoint
UPDATE "entities" e SET "is_container" = true FROM "entity_types" t WHERE t."type" = e."type" AND t."container";--> statement-breakpoint
SELECT entities_access_path_rebuild();--> statement-breakpoint
CREATE INDEX "entities_container_idx" ON "entities" ("id") WHERE "is_container";--> statement-breakpoint
-- The entity types and notification kinds of components installed but not enabled, hidden from every
-- read. plpgsql, so the planner keeps it one opaque call per statement instead of inlining the join
-- into every access check.
CREATE FUNCTION "audit_hidden_entity_types"() RETURNS text[] LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN array(SELECT t.type FROM entity_types t JOIN components c ON c.id = t.component_id WHERE c.status <> 'enabled');
END
$$;--> statement-breakpoint
CREATE FUNCTION "audit_hidden_notification_kinds"() RETURNS text[] LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN array(SELECT k.kind FROM notification_kinds k JOIN components c ON c.id = k.component_id WHERE c.status <> 'enabled');
END
$$;
