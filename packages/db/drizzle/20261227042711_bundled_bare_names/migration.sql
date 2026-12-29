-- A built-in feature's bare item types and notification kinds (`event`, `calendar`) belong to its
-- official component whenever the image's own package holds the id (source `bundled`), not only
-- once it adopted the feature's data: a fresh install chooses calendar at setup or from the store,
-- and nothing is adopted. Only bundled packages may keep bare names; someone else's package that
-- holds the id never owns them.
CREATE OR REPLACE FUNCTION "audit_hidden_entity_types"() RETURNS text[] LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN array(SELECT t.type FROM entity_types t JOIN components c ON c.id = t.component_id
    WHERE c.status <> 'enabled' AND (starts_with(t.type, c.id || ':') OR c.source = 'bundled'));
END
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "audit_hidden_notification_kinds"() RETURNS text[] LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN array(SELECT k.kind FROM notification_kinds k JOIN components c ON c.id = k.component_id
    WHERE c.status <> 'enabled' AND (starts_with(k.kind, c.id || ':') OR c.source = 'bundled'));
END
$$;
