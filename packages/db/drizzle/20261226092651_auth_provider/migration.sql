CREATE TABLE "auth_provider_settings" (
	"provider" text PRIMARY KEY,
	"settings" jsonb DEFAULT '{}' NOT NULL,
	"link_by_email" boolean DEFAULT false NOT NULL,
	"mfa_by_provider" boolean DEFAULT false NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_sessions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"token_hash" text NOT NULL UNIQUE,
	"user_id" uuid NOT NULL,
	"scope" text DEFAULT 'full' NOT NULL,
	"provider" text NOT NULL,
	"issuer" text NOT NULL,
	"subject" text NOT NULL,
	"provider_session_ref" text,
	"mfa_at" timestamp with time zone,
	"auth_epoch" integer NOT NULL,
	"revalidate_after" timestamp with time zone,
	"bound_ip" text NOT NULL,
	"bound_ua" text NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "auth_sessions_scope_check" CHECK ("scope" in ('full', 'recovery'))
);
--> statement-breakpoint
CREATE TABLE "auth_state" (
	"id" smallint PRIMARY KEY DEFAULT 1,
	"provider" text NOT NULL,
	"issuer" text NOT NULL,
	"settings" jsonb NOT NULL,
	"digest" text NOT NULL,
	"epoch" integer DEFAULT 1 NOT NULL,
	"switched_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_state_single_check" CHECK ("id" = 1)
);
--> statement-breakpoint
CREATE TABLE "auth_tokens" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"kind" text NOT NULL,
	"token_hash" text NOT NULL UNIQUE,
	"user_id" uuid,
	"session_id" uuid,
	"data" jsonb DEFAULT '{}' NOT NULL,
	"auth_epoch" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	CONSTRAINT "auth_tokens_kind_check" CHECK ("kind" in ('flow', 'proof', 'recovery', 'reauth_code', 'test'))
);
--> statement-breakpoint
CREATE TABLE "identity_links" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"provider" text NOT NULL,
	"issuer" text NOT NULL,
	"subject" text NOT NULL,
	"user_id" uuid NOT NULL,
	"linked_by" text NOT NULL,
	"linked_by_user" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_links_subject_uq" UNIQUE("provider","issuer","subject"),
	CONSTRAINT "identity_links_user_uq" UNIQUE("provider","issuer","user_id"),
	CONSTRAINT "identity_links_source_check" CHECK ("linked_by" in ('setup', 'invite', 'migration', 'verified_email', 'admin', 'switch', 'cli'))
);
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "email_proven_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "auth_sessions_user_idx" ON "auth_sessions" ("user_id");--> statement-breakpoint
CREATE INDEX "auth_tokens_expires_idx" ON "auth_tokens" ("expires_at");--> statement-breakpoint
CREATE INDEX "identity_links_user_idx" ON "identity_links" ("user_id");--> statement-breakpoint
ALTER TABLE "auth_provider_settings" ADD CONSTRAINT "auth_provider_settings_updated_by_user_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "auth_tokens" ADD CONSTRAINT "auth_tokens_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "auth_tokens" ADD CONSTRAINT "auth_tokens_session_id_auth_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "auth_sessions"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "identity_links" ADD CONSTRAINT "identity_links_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "identity_links" ADD CONSTRAINT "identity_links_linked_by_user_user_id_fkey" FOREIGN KEY ("linked_by_user") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
-- The built-in provider is active, as it was before providers existed. The digest is the SHA-256
-- of `{"issuer":"audit","provider":"builtin","settings":{}}` (`configDigest` in the application).
INSERT INTO "auth_state" ("id", "provider", "issuer", "settings", "digest", "epoch") VALUES
	(1, 'builtin', 'audit', '{}', 'd733b53302d28c19436a57a30f19fbb1ff82b07ef5933d349985825ec0156cfa', 1);--> statement-breakpoint
-- Every existing account signs in through the built-in provider, whose subject is the account id.
INSERT INTO "identity_links" ("provider", "issuer", "subject", "user_id", "linked_by")
	SELECT 'builtin', 'audit', u."id"::text, u."id", 'migration'
	FROM "user" u JOIN "user_profiles" p ON p."user_id" = u."id"
	WHERE p."deleted_at" IS NULL;--> statement-breakpoint
-- Sessions now live in `auth_sessions` under their own cookie: everyone signs in once more.
DELETE FROM "session";--> statement-breakpoint
INSERT INTO "notification_kinds" ("kind", "component_id") VALUES ('account_linked', NULL);
