ALTER TABLE "auth_sessions" ADD COLUMN "revoked_reason" text;--> statement-breakpoint
ALTER TABLE "identity_links" ADD COLUMN "confirmed_at" timestamp with time zone DEFAULT now();--> statement-breakpoint
ALTER TABLE "identity_links" ADD COLUMN "confirmed_by" text;--> statement-breakpoint
ALTER TABLE "identity_links" ADD CONSTRAINT "identity_links_confirmer_check" CHECK ("confirmed_by" in ('person', 'owner'));--> statement-breakpoint
INSERT INTO "notification_kinds" ("kind", "component_id") VALUES ('identity_linked', NULL);
--> statement-breakpoint
-- Reset links of people deactivated before this release (deactivation now removes them).
DELETE FROM "verification" WHERE "identifier" LIKE 'reset-password:%' AND "value" IN (SELECT "user_id"::text FROM "user_profiles" WHERE "deactivated_at" IS NOT NULL);
