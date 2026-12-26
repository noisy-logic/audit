ALTER TABLE "components" ADD COLUMN "adopted_at" timestamp with time zone;--> statement-breakpoint
-- A component owns the item types and notification kinds named `<its id>:…`, and the built-in
-- feature's ones registered under its id only once it adopted that feature's data: a component that
-- merely shares the id never hides them.
CREATE OR REPLACE FUNCTION "audit_hidden_entity_types"() RETURNS text[] LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN array(SELECT t.type FROM entity_types t JOIN components c ON c.id = t.component_id
    WHERE c.status <> 'enabled' AND (starts_with(t.type, c.id || ':') OR c.adopted_at IS NOT NULL));
END
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "audit_hidden_notification_kinds"() RETURNS text[] LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN array(SELECT k.kind FROM notification_kinds k JOIN components c ON c.id = k.component_id
    WHERE c.status <> 'enabled' AND (starts_with(k.kind, c.id || ':') OR c.adopted_at IS NOT NULL));
END
$$;
