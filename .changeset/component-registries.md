---
"@audit/server": minor
---

Items a component adds to the workspace now follow the component: while it is disabled or uninstalled they are hidden from everyone (search, links, backlinks, the inbox), and purging it deletes them with its notifications and everyone's settings for them. The upgrade registers the existing item and notification types in the database; nothing changes for existing data. `bun run bench:access` times the access checks against a database, like `bench:search`.
