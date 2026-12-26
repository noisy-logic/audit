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
- A bundled component can take over a built-in feature's data when the server starts.
