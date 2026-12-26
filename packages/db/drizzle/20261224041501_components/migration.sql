CREATE TABLE "component_migrations" (
	"component_id" text,
	"name" text,
	"hash" text NOT NULL,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "component_migrations_pkey" PRIMARY KEY("component_id","name")
);
--> statement-breakpoint
CREATE TABLE "component_secrets" (
	"component_id" text,
	"name" text,
	"ciphertext" text NOT NULL,
	"nonce" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "component_secrets_pkey" PRIMARY KEY("component_id","name")
);
--> statement-breakpoint
CREATE TABLE "components" (
	"id" text PRIMARY KEY,
	"version" text NOT NULL,
	"name" text NOT NULL,
	"manifest" jsonb NOT NULL,
	"package" bytea,
	"sha256" text NOT NULL,
	"size" integer NOT NULL,
	"status" text NOT NULL,
	"last_error" text,
	"source" text NOT NULL,
	"installed_by" uuid,
	"installed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "components_status_check" CHECK ("status" in ('enabled', 'disabled', 'failed', 'uninstalled')),
	CONSTRAINT "components_source_check" CHECK ("source" in ('bundled', 'upload')),
	CONSTRAINT "components_package_check" CHECK (("status" = 'uninstalled') = ("package" is null))
);
--> statement-breakpoint
ALTER TABLE "notifications" ALTER COLUMN "entity_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "component_migrations" ADD CONSTRAINT "component_migrations_component_id_components_id_fkey" FOREIGN KEY ("component_id") REFERENCES "components"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "component_secrets" ADD CONSTRAINT "component_secrets_component_id_components_id_fkey" FOREIGN KEY ("component_id") REFERENCES "components"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "components" ADD CONSTRAINT "components_installed_by_user_id_fkey" FOREIGN KEY ("installed_by") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_entity_check" CHECK (("kind" = 'component') = ("entity_id" is null));--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_check", ADD CONSTRAINT "notifications_kind_check" CHECK ("kind" in ('task_due_soon', 'task_overdue', 'task_assigned', 'mention', 'doc_review_due', 'direct_message', 'thread_reply', 'task_unassigned', 'task_changed', 'comment_added', 'invite_accepted', 'event_invited', 'event_changed', 'event_reminder', 'ai_proposal', 'component'));--> statement-breakpoint
ALTER TABLE "notification_prefs" DROP CONSTRAINT "notification_prefs_kind_check", ADD CONSTRAINT "notification_prefs_kind_check" CHECK ("kind" in ('task_due_soon', 'task_overdue', 'task_assigned', 'mention', 'doc_review_due', 'direct_message', 'thread_reply', 'task_unassigned', 'task_changed', 'comment_added', 'invite_accepted', 'event_invited', 'event_changed', 'event_reminder', 'ai_proposal', 'component'));--> statement-breakpoint
-- Component migrations run as the owner login, which records them; the app only reads the list.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON component_migrations FROM audit_app;
