CREATE TABLE "component_delegations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"component_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "component_delegations_purpose_check" CHECK (length("purpose") between 1 and 200)
);
--> statement-breakpoint
CREATE INDEX "component_delegations_user_idx" ON "component_delegations" ("user_id");--> statement-breakpoint
CREATE INDEX "component_delegations_component_idx" ON "component_delegations" ("component_id");--> statement-breakpoint
ALTER TABLE "component_delegations" ADD CONSTRAINT "component_delegations_component_id_components_id_fkey" FOREIGN KEY ("component_id") REFERENCES "components"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "component_delegations" ADD CONSTRAINT "component_delegations_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "trail_events" DROP CONSTRAINT "trail_events_actor_type_check", ADD CONSTRAINT "trail_events_actor_type_check" CHECK ("actor_type" in ('user', 'ai', 'component', 'system'));--> statement-breakpoint
ALTER TABLE "components" DROP CONSTRAINT "components_status_check", ADD CONSTRAINT "components_status_check" CHECK ("status" in ('enabled', 'disabled', 'failed', 'blocked', 'uninstalled'));