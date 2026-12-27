CREATE TABLE "identity_link_removals" (
	"provider" text,
	"issuer" text,
	"subject" text,
	"user_id" uuid NOT NULL,
	"removed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_link_removals_pkey" PRIMARY KEY("provider","issuer","subject")
);
--> statement-breakpoint
CREATE INDEX "identity_link_removals_user_idx" ON "identity_link_removals" ("user_id");--> statement-breakpoint
ALTER TABLE "identity_link_removals" ADD CONSTRAINT "identity_link_removals_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;