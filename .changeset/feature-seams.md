---
"@audit/server": minor
---

Calendar, the graph and the assistant now plug into the server the way components do, ahead of becoming components. Three things change for integrators:

- Components can no longer subscribe to `EventChanged` and `CalendarChanged`. They subscribe to `calendar:event.changed` and `calendar:calendar.changed` instead (`data.kind` says what changed). Open tabs get calendar changes as `ComponentRealtime` from `calendar`.
- `GET /api/admin/maintenance` no longer reports `reembed`. Its status is now at `GET /api/admin/maintenance/reembed`; requesting a re-embedding stays `POST /api/admin/maintenance/reembed`.
- The `audit rotate-secret` result lists the re-sealed values per kind (`sealed`) instead of `aiKeys`. The CLI message and the audit log entry are unchanged.

New in the component API:

- An item type's resolver can give a dated route (`startsAt`), rich text that becomes the item's references (`index` → `content`), and names a `[[Name]]` link may point at (`named`, `namedByTitle` for plain `[[Title]]` links that no doc answers).
- `contributes.itemLinks` makes retention purge linked items together.
- A bundled component can take over a built-in feature's data when the server starts. The audit log records it as `component.adopted`, by the system.
- Two new manifest permissions the server enforces, shown to the owner at install: `content.read_all` and `assistant`. `person.assistant()` needs `assistant`, and the audit log shows such edits as the assistant's on behalf of the person.
- `host.items.text(itemIds)` (needs `content.read_all`) reads the text of any item, private and deleted ones included, up to 200 per call.
- The `ItemsIndexed` event says which items' text changed (`changed`, `reindex` or `restored`). Subscribing to it needs `content.read_all`.
- `host.net.fetch(url, init)` (needs `network`) reaches https servers on public addresses and returns redirects instead of following them. `COMPONENT_PRIVATE_HOSTS` lists private addresses one component may reach too, plain http included, as `<component>=<host>:<port>`; a bare host is refused at start.
