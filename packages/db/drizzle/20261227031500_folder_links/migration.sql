-- A folder is a link target: `[[engineering/Guides]]`, which a vault writes as `[[Guides/]]`.
UPDATE "entity_types" SET "linkable" = true WHERE "type" = 'folder';
