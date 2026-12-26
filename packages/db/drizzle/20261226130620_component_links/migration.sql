CREATE TABLE "component_settings" (
	"component_id" text NOT NULL,
	"scope" text NOT NULL,
	"user_id" uuid,
	"project_id" uuid,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "component_settings_key" UNIQUE NULLS NOT DISTINCT("component_id","scope","user_id","project_id","key"),
	CONSTRAINT "component_settings_scope_check" CHECK ("scope" in ('workspace', 'user', 'project')),
	CONSTRAINT "component_settings_owner_check" CHECK (("scope" = 'user') = ("user_id" is not null) and ("scope" = 'project') = ("project_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "component_secrets" DROP CONSTRAINT "component_secrets_pkey";--> statement-breakpoint
ALTER TABLE "component_secrets" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "component_secrets" ADD CONSTRAINT "component_secrets_name_key" UNIQUE NULLS NOT DISTINCT("component_id","user_id","name");--> statement-breakpoint
CREATE INDEX "component_secrets_user_idx" ON "component_secrets" ("user_id");--> statement-breakpoint
CREATE INDEX "component_settings_user_idx" ON "component_settings" ("user_id");--> statement-breakpoint
CREATE INDEX "trail_events_on_behalf_idx" ON "trail_events" ("on_behalf_of","at" DESC NULLS LAST) WHERE "on_behalf_of" is not null;--> statement-breakpoint
ALTER TABLE "component_secrets" ADD CONSTRAINT "component_secrets_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "component_settings" ADD CONSTRAINT "component_settings_component_id_components_id_fkey" FOREIGN KEY ("component_id") REFERENCES "components"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "component_settings" ADD CONSTRAINT "component_settings_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "component_settings" ADD CONSTRAINT "component_settings_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "component_settings" ADD CONSTRAINT "component_settings_updated_by_user_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "user"("id") ON DELETE SET NULL;