-- v3.0.0: projects are addressed by a slug made from their name instead of a key.
--
-- `audit_slug_part` is `slugPart` of packages/domain/src/projects/slug.ts in SQL: lower case, a Latin
-- letter without its accents, letters (Alphabetic) and decimal digits of other scripts as they are
-- with the marks that follow them, everything else one `-`, none at the ends, at most 60 characters.
-- Projects take their slugs oldest first; a later one with the same slug takes the next number.
CREATE FUNCTION pg_temp.audit_slug_part(name text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  slug text := '';
  in_word boolean := false;
  ch text;
  decomposed text;
BEGIN
  FOREACH ch IN ARRAY regexp_split_to_array(lower(name COLLATE pg_unicode_fast), '') LOOP
    decomposed := normalize(ch, NFD);
    IF decomposed ~ '^[a-z0-9]' THEN
      slug := slug || regexp_replace(decomposed, '[^a-z0-9]', '', 'g');
      in_word := true;
    ELSIF ch IN ('ß', 'æ', 'œ', 'ø', 'đ', 'ð', 'ł', 'þ', 'ı', 'ħ', 'ŧ', 'ŋ') THEN
      slug := slug || CASE ch
        WHEN 'ß' THEN 'ss' WHEN 'æ' THEN 'ae' WHEN 'œ' THEN 'oe' WHEN 'ø' THEN 'o'
        WHEN 'đ' THEN 'd' WHEN 'ð' THEN 'd' WHEN 'ł' THEN 'l' WHEN 'þ' THEN 'th'
        WHEN 'ı' THEN 'i' WHEN 'ħ' THEN 'h' WHEN 'ŧ' THEN 't' ELSE 'n' END;
      in_word := true;
    -- A combining mark sorts before U+0345 (combining class 240) when its own class is lower.
    ELSIF (ch COLLATE pg_unicode_fast) ~ '^[[:alpha:][:digit:]]$'
      OR (in_word AND normalize(U&'\0345' || ch, NFD) <> U&'\0345' || ch) THEN
      slug := slug || ch;
      in_word := true;
    ELSE
      IF in_word THEN slug := slug || '-'; END IF;
      in_word := false;
    END IF;
  END LOOP;
  RETURN regexp_replace(left(slug, 60), '^-+|-+$', '', 'g');
END
$$;
--> statement-breakpoint
CREATE TABLE "project_aliases" (
	"slug" text PRIMARY KEY,
	"project_id" uuid NOT NULL
);
--> statement-breakpoint
ALTER TABLE "projects" DROP CONSTRAINT "projects_key_key";--> statement-breakpoint
ALTER TABLE "projects" DROP CONSTRAINT "projects_key_check";--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "slug" text;--> statement-breakpoint
DO $$
DECLARE
  project record;
  base text;
  candidate text;
  n integer;
BEGIN
  FOR project IN
    SELECT p.id, p.name FROM projects p JOIN entities e ON e.id = p.id ORDER BY e.created_at, p.id
  LOOP
    base := coalesce(nullif(pg_temp.audit_slug_part(project.name), ''), 'project');
    candidate := base;
    n := 1;
    WHILE EXISTS (SELECT 1 FROM projects WHERE slug = candidate) LOOP
      n := n + 1;
      candidate := regexp_replace(left(base, 60 - length('-' || n)), '-+$', '') || '-' || n;
    END LOOP;
    UPDATE projects SET slug = candidate WHERE id = project.id;
  END LOOP;
END
$$;
--> statement-breakpoint
-- Task notifications named the task by its finished key; they hold the project and number now and
-- show the current name.
UPDATE notifications n
SET payload = (n.payload - 'taskKey')
  || jsonb_build_object('projectId', p.id, 'number', split_part(n.payload ->> 'taskKey', '-', 2)::integer)
FROM projects p
WHERE n.payload ? 'taskKey'
  AND n.payload ->> 'taskKey' ~ '^[A-Z]{2,6}-[0-9]{1,9}$'
  AND p.key = split_part(n.payload ->> 'taskKey', '-', 1);
--> statement-breakpoint
-- What search indexed from the key: a task's `ENG-14` becomes `#14` (`engineering#14` is looked up by
-- project and number), a project is found by its slug and name.
UPDATE entities e
SET search_text = '#' || t.number || substr(e.search_text, length(p.key || '-' || t.number) + 1)
FROM tasks t JOIN projects p ON p.id = t.project_id
WHERE e.id = t.id AND starts_with(e.search_text, p.key || '-' || t.number);
--> statement-breakpoint
UPDATE entities e
SET search_text = p.slug || ' ' || p.name
FROM projects p
WHERE e.id = p.id;
--> statement-breakpoint
-- A project channel still named after the key takes the slug, or the next free name when a public
-- channel already has it.
DO $$
DECLARE
  channel record;
  candidate text;
  n integer;
BEGIN
  FOR channel IN
    SELECT c.id, p.slug, c.topic FROM channels c JOIN projects p ON p.id = c.project_id
    WHERE c.name = lower(p.key) ORDER BY p.slug
  LOOP
    candidate := channel.slug;
    n := 1;
    WHILE EXISTS (
      SELECT 1 FROM channels o
      WHERE o.name = candidate AND o.kind = 'public' AND o.project_id IS NULL
    ) LOOP
      n := n + 1;
      candidate := regexp_replace(left(channel.slug, 60 - length('-' || n)), '-+$', '') || '-' || n;
    END LOOP;
    UPDATE channels SET name = candidate WHERE id = channel.id;
    UPDATE entities
    SET title = candidate,
      search_text = CASE WHEN channel.topic = '' THEN candidate ELSE candidate || ' ' || channel.topic END
    WHERE id = channel.id;
  END LOOP;
END
$$;
--> statement-breakpoint
-- A project's team was `<key>-team`; it is named by the project's id now, which no rename changes.
UPDATE teams SET slug = 'project-' || project_id WHERE kind = 'project';--> statement-breakpoint
ALTER TABLE "projects" ALTER COLUMN "slug" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "key";--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_slug_key" UNIQUE("slug");--> statement-breakpoint
CREATE INDEX "project_aliases_project_idx" ON "project_aliases" ("project_id");--> statement-breakpoint
ALTER TABLE "project_aliases" ADD CONSTRAINT "project_aliases_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;
