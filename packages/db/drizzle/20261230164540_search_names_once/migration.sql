-- A new install (nothing but the workspace's space) has nothing older versions derived: its
-- rebuild counts as done.
INSERT INTO "derived_upgrades" ("name") SELECT 'references-shared-text-3' WHERE NOT EXISTS (SELECT 1 FROM "entities" WHERE "type" <> 'space');
