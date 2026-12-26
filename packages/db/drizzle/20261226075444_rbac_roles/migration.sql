CREATE TABLE "permissions" (
	"id" text PRIMARY KEY,
	"component_id" text,
	"scope" text NOT NULL,
	"grantable" boolean NOT NULL,
	"default_roles" text[] NOT NULL,
	"title" jsonb,
	"description" jsonb,
	CONSTRAINT "permissions_scope_check" CHECK ("scope" in ('workspace', 'project')),
	CONSTRAINT "permissions_owner_check" CHECK ('owner' = any("default_roles") and "default_roles" <@ array['owner', 'admin', 'member', 'guest']),
	CONSTRAINT "permissions_component_check" CHECK (("component_id" is null) = (strpos("id", ':') = 0)
        and ("component_id" is null or "id" like "component_id" || ':%')
        and ("component_id" is null) = ("title" is null))
);
--> statement-breakpoint
CREATE TABLE "role_assignments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"role_id" text NOT NULL,
	"user_id" uuid,
	"team_id" uuid,
	"project_id" uuid,
	"assigned_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "role_assignments_uq" UNIQUE NULLS NOT DISTINCT("role_id","user_id","team_id","project_id"),
	CONSTRAINT "role_assignments_principal_check" CHECK (num_nonnulls("user_id", "team_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "role_permissions" (
	"role_id" text,
	"permission" text,
	CONSTRAINT "role_permissions_pkey" PRIMARY KEY("role_id","permission")
);
--> statement-breakpoint
CREATE TABLE "roles" (
	"id" text PRIMARY KEY,
	"kind" text NOT NULL,
	"component_id" text,
	"name" jsonb NOT NULL,
	"description" jsonb NOT NULL,
	"pending_permissions" text[],
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "roles_kind_check" CHECK ("kind" in ('component', 'custom')),
	CONSTRAINT "roles_component_check" CHECK (("kind" = 'component') = ("component_id" is not null)
        and ("component_id" is null or "id" like "component_id" || ':%'))
);
--> statement-breakpoint
CREATE INDEX "permissions_component_idx" ON "permissions" ("component_id");--> statement-breakpoint
CREATE INDEX "role_assignments_user_idx" ON "role_assignments" ("user_id") WHERE "user_id" is not null;--> statement-breakpoint
CREATE INDEX "role_assignments_team_idx" ON "role_assignments" ("team_id") WHERE "team_id" is not null;--> statement-breakpoint
CREATE INDEX "role_permissions_permission_idx" ON "role_permissions" ("permission");--> statement-breakpoint
CREATE UNIQUE INDEX "roles_custom_name_uq" ON "roles" (lower("name" ->> 'en')) WHERE "kind" = 'custom';--> statement-breakpoint
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_role_id_roles_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_team_id_teams_id_fkey" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_assigned_by_user_id_fkey" FOREIGN KEY ("assigned_by") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_role_id_roles_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permission_permissions_id_fkey" FOREIGN KEY ("permission") REFERENCES "permissions"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_created_by_user_id_fkey" FOREIGN KEY ("created_by") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
-- Core's workspace capabilities, with the built-in roles that held each before roles existed, so an
-- upgraded workspace behaves exactly as before. `@audit/domain/permissions` is the source; a test
-- compares these rows with it. Workspace settings, members, private reads, access overrides, AI
-- settings, role management, components and every owner-only capability are never grantable.
INSERT INTO "permissions" ("id", "component_id", "scope", "grantable", "default_roles") VALUES
	('workspace.settings', NULL, 'workspace', false, '{owner,admin}'),
	('members.manage', NULL, 'workspace', false, '{owner,admin}'),
	('invites.create', NULL, 'workspace', true, '{owner,admin,member}'),
	('invites.manage', NULL, 'workspace', true, '{owner,admin}'),
	('teams.manage', NULL, 'workspace', true, '{owner,admin}'),
	('ai.configure', NULL, 'workspace', false, '{owner,admin}'),
	('trail.read', NULL, 'workspace', true, '{owner,admin}'),
	('projects.create', NULL, 'workspace', true, '{owner,admin,member}'),
	('channels.create_public', NULL, 'workspace', true, '{owner,admin,member}'),
	('private.read', NULL, 'workspace', false, '{owner,admin}'),
	('access.override', NULL, 'workspace', false, '{owner,admin}'),
	('roles.manage', NULL, 'workspace', false, '{owner,admin}'),
	('workspace.transfer', NULL, 'workspace', false, '{owner}'),
	('workspace.delete', NULL, 'workspace', false, '{owner}'),
	('members.delete', NULL, 'workspace', false, '{owner}'),
	('components.manage', NULL, 'workspace', false, '{owner}');
