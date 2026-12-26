CREATE TABLE "derived_upgrades" (
	"name" text PRIMARY KEY,
	"completed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- A new install has nothing older versions derived: its rebuild counts as done.
INSERT INTO "derived_upgrades" ("name") SELECT 'references-shared-text-1' WHERE NOT EXISTS (SELECT 1 FROM "entities");
