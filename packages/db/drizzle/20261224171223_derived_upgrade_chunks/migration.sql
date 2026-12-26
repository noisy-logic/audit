-- A new install has nothing older versions derived: its rebuild counts as done.
INSERT INTO "derived_upgrades" ("name") SELECT 'references-shared-text-2' WHERE NOT EXISTS (SELECT 1 FROM "entities");
