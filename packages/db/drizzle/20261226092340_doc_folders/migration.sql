CREATE TABLE "folders" (
	"id" uuid PRIMARY KEY,
	"position" text NOT NULL,
	"personal_owner_id" uuid,
	"daily_folder" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "folders" ADD CONSTRAINT "folders_id_entities_id_fkey" FOREIGN KEY ("id") REFERENCES "entities"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "folders" ADD CONSTRAINT "folders_personal_owner_id_user_id_fkey" FOREIGN KEY ("personal_owner_id") REFERENCES "user"("id");--> statement-breakpoint
ALTER TABLE "vault_imports" ADD COLUMN "root_folder_id" uuid;--> statement-breakpoint
-- Dropped before any docs row goes: the parent link cascaded, and would delete the children of a
-- folder doc converted in place.
ALTER TABLE "vault_imports" DROP CONSTRAINT "vault_imports_root_doc_id_docs_id_fkey";--> statement-breakpoint
ALTER TABLE "docs" DROP CONSTRAINT "docs_parent_doc_id_docs_id_fkey";--> statement-breakpoint
-- Folders are items like docs, and are not link targets: Obsidian links notes, never folders.
UPDATE "entity_types" SET "linkable" = false WHERE "type" = 'folder';--> statement-breakpoint
-- A fractional-index key just below `b`, as `keyBetween(null, b)` makes it (domain/ordering.ts).
CREATE FUNCTION "audit_doc_folders_key_before"(b text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  digits constant text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  prefix text := '';
  rest text := b;
  first_digit int;
BEGIN
  IF rest IS NULL OR rest = '' THEN RETURN 'V'; END IF;
  WHILE left(rest, 1) = '0' LOOP
    prefix := prefix || '0';
    rest := substr(rest, 2);
  END LOOP;
  IF rest = '' THEN RETURN prefix || '0V'; END IF;
  first_digit := strpos(digits, left(rest, 1)) - 1;
  IF first_digit > 1 THEN RETURN prefix || substr(digits, round(0.5 * first_digit)::int + 1, 1); END IF;
  IF length(rest) > 1 THEN RETURN prefix || left(rest, 1); END IF;
  RETURN prefix || '0V';
END
$$;--> statement-breakpoint
-- Which docs become folders, deleted ones included so a restore finds its place: every doc with
-- child docs, every "Daily notes" folder and every vault import's root. One with no text, no
-- versions, comments, links to it, aliases, properties, icon or review becomes a plain folder in
-- place (same id); any other keeps its id, links, versions, comments and state as the note of the
-- same name inside a new folder that takes its place, order, restriction and grants.
CREATE TEMPORARY TABLE "doc_folder_conversion" ON COMMIT DROP AS
SELECT d.id AS doc_id, e.parent_id AS old_parent_id,
  (
    (d.content IS NULL OR NOT jsonb_path_exists(d.content,
      '$.content[*] ? (@.type != "paragraph" || exists(@.content[*]))'))
    AND d.content_text = ''
    AND cardinality(d.aliases) = 0 AND d.properties = '{}'::jsonb
    AND d.icon IS NULL AND d.review_every_days IS NULL AND d.daily_date IS NULL
    AND NOT EXISTS (SELECT 1 FROM doc_versions v WHERE v.doc_id = d.id)
    AND NOT EXISTS (SELECT 1 FROM comments c WHERE c.target_id = d.id)
    AND NOT EXISTS (SELECT 1 FROM "references" r WHERE r.target_id = d.id)
  ) AS in_place,
  NULL::uuid AS folder_id
FROM docs d
JOIN entities e ON e.id = d.id
WHERE d.daily_folder
  OR EXISTS (SELECT 1 FROM docs c WHERE c.parent_doc_id = d.id)
  OR EXISTS (SELECT 1 FROM vault_imports v WHERE v.root_doc_id = d.id);--> statement-breakpoint
UPDATE "doc_folder_conversion" SET folder_id = CASE WHEN in_place THEN doc_id ELSE uuidv7() END;--> statement-breakpoint
-- New folders for the docs that stay notes, beside them for now.
INSERT INTO entities (id, type, project_id, parent_id, title, restricted, created_by, created_at, updated_at, deleted_at)
SELECT fc.folder_id, 'folder', e.project_id, e.parent_id, e.title, e.restricted, e.created_by, e.created_at, e.updated_at, e.deleted_at
FROM doc_folder_conversion fc JOIN entities e ON e.id = fc.doc_id
WHERE NOT fc.in_place;--> statement-breakpoint
INSERT INTO folders (id, position, personal_owner_id, daily_folder, created_at)
SELECT fc.folder_id, d.position, d.personal_owner_id, d.daily_folder, d.created_at
FROM doc_folder_conversion fc JOIN docs d ON d.id = fc.doc_id;--> statement-breakpoint
-- The folder takes the doc's grants; its note then inherits them through the folder.
UPDATE access_entries ae SET resource_id = fc.folder_id
FROM doc_folder_conversion fc
WHERE ae.resource_id = fc.doc_id AND NOT fc.in_place;--> statement-breakpoint
-- Child docs move into the folder that replaced their parent doc.
UPDATE entities c SET parent_id = fc.folder_id
FROM docs cd JOIN doc_folder_conversion fc ON fc.doc_id = cd.parent_doc_id
WHERE c.id = cd.id AND c.parent_id IS DISTINCT FROM fc.folder_id;--> statement-breakpoint
-- A new folder sits where its doc sat, in the folder that replaced the doc's own parent doc.
UPDATE entities f SET parent_id = coalesce(parent.folder_id, fc.old_parent_id)
FROM doc_folder_conversion fc
LEFT JOIN doc_folder_conversion parent ON parent.doc_id = fc.old_parent_id
WHERE f.id = fc.folder_id AND NOT fc.in_place
  AND f.parent_id IS DISTINCT FROM coalesce(parent.folder_id, fc.old_parent_id);--> statement-breakpoint
-- The note goes inside its folder, unrestricted, first: below the smallest key of its new siblings
-- in byte order.
UPDATE docs d SET position = audit_doc_folders_key_before((
  SELECT min(s.position COLLATE "C") FROM docs s WHERE s.parent_doc_id = fc.doc_id
))
FROM doc_folder_conversion fc
WHERE d.id = fc.doc_id AND NOT fc.in_place;--> statement-breakpoint
UPDATE entities n SET parent_id = fc.folder_id, restricted = false
FROM doc_folder_conversion fc
WHERE n.id = fc.doc_id AND NOT fc.in_place;--> statement-breakpoint
-- A doc converted in place is the folder: no doc row, no text, nothing derived from text.
UPDATE entities e SET type = 'folder', search_text = ''
FROM doc_folder_conversion fc
WHERE e.id = fc.doc_id AND fc.in_place;--> statement-breakpoint
DELETE FROM embeddings em USING doc_folder_conversion fc
WHERE em.entity_id = fc.doc_id AND fc.in_place;--> statement-breakpoint
UPDATE vault_imports v SET root_folder_id = fc.folder_id
FROM doc_folder_conversion fc
WHERE fc.doc_id = v.root_doc_id;--> statement-breakpoint
DELETE FROM docs d USING doc_folder_conversion fc
WHERE d.id = fc.doc_id AND fc.in_place;--> statement-breakpoint
DROP FUNCTION "audit_doc_folders_key_before"(text);--> statement-breakpoint
SELECT entities_access_path_rebuild();--> statement-breakpoint
DROP INDEX "docs_parent_idx";--> statement-breakpoint
ALTER TABLE "vault_imports" DROP COLUMN "root_doc_id";--> statement-breakpoint
ALTER TABLE "docs" DROP COLUMN "parent_doc_id";--> statement-breakpoint
-- Dropping `daily_folder` drops the partial index that names it; it comes back without it.
ALTER TABLE "docs" DROP COLUMN "daily_folder";--> statement-breakpoint
CREATE INDEX "docs_project_daily_idx" ON "docs" ("project_id","daily_date") WHERE "daily_date" is not null;--> statement-breakpoint
CREATE INDEX "folders_personal_idx" ON "folders" ("personal_owner_id") WHERE "personal_owner_id" is not null;--> statement-breakpoint
CREATE INDEX "folders_daily_idx" ON "folders" ("id") WHERE "daily_folder";--> statement-breakpoint
ALTER TABLE "vault_imports" ADD CONSTRAINT "vault_imports_root_folder_id_folders_id_fkey" FOREIGN KEY ("root_folder_id") REFERENCES "folders"("id") ON DELETE SET NULL;
