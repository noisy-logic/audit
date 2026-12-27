---
"@audit/server": minor
---

Calendar, the graph and the assistant now plug into the server the way components do, ahead of becoming components. Three things change for integrators:

- Components can no longer subscribe to `EventChanged` and `CalendarChanged`. They subscribe to `calendar:event.changed` and `calendar:calendar.changed` instead (`data.kind` says what changed). Open tabs get calendar changes as `ComponentRealtime` from `calendar`.
- `GET /api/admin/maintenance` no longer reports `reembed`. Its status is now at `GET /api/admin/maintenance/reembed`; requesting a re-embedding stays `POST /api/admin/maintenance/reembed`.
- The `audit rotate-secret` result lists the re-sealed values per kind (`sealed`) instead of `aiKeys`. The CLI message and the audit log entry are unchanged.

For administrators:

- Installing or updating a component now has two steps. First you inspect the package and see its name, version, hash and each permission it asks for, explained in your language. Then you install exactly that package with the permissions you accepted, and confirm with your password. A different package, or a permission you did not accept, is refused, and that refusal does not use up your password confirmation. `POST /api/admin/components/inspect` and `POST /api/admin/components/upload/inspect` do the first step; `install` and `upload` now take `sha256` and `permissions`.
- An update that asks for a new permission waits until you accept it; the installed version keeps running. The audit entries `component.installed` and `component.updated` list the permissions, and an update the new ones (`added`).
- The ids of built-in features and official components (`assistant`, `calendar`, `graph`, `mail`, `github`, `auth-better-auth`, `auth-password-api`, `auth-oidc`) and of packages in the bundled folder are reserved: an upload with one of them is refused, so it cannot take over or delete their data. If an uploaded package already holds a built-in feature's id, the server refuses to hand it that feature's data, leaves it disabled with the reason, logs an error at every start and records `component.adoption_refused` once.
- A bundled component that takes over a built-in feature's data at start records `component.adopted`, by the system, even when the server stops right after the take-over: the entry is then written at the next start. The component list shows when (`adoptedAt`).
- `COMPONENT_PRIVATE_HOSTS` lets a component reach a server on your own network. Each entry names one component, one host and one port, `<component>=<host>:<port>` (such as `assistant=ollama:11434`). Any other form stops the server at start with a message that shows the right one.
- A live update connection now closes when the person's role or permissions changed, also when the notice from another instance was lost, and the app reconnects under the new rights. Before, only the session was checked again, so someone who lost access to a restricted project could keep seeing who was looking at it.
- Messages and comments that an assistant wrote for a person carry `assistedBy` (the component's id, or `assistant` for the built-in AI) in the app and in the person's export.

For component authors:

- `permissions` are explained to the owner before install. `content.read_all`, `assistant` and `network` are checked by the host API, not a sandbox. After `activate`, a component may only register what its manifest declares.
- A person's handle ends with the request it came from: when the response ends (a stream once it ends or is cancelled), when the client goes away, or when the person's session, membership, role or permissions change. The route's new `signal` fires at that moment. A handle from a delegation is checked again on every call and stops working once the delegation is revoked. `host.delegations.revoke(id)` now works for a delegation the component holds.
- `endWhenUnreadable(itemIds)` on a route's request ends the request, its handle and its streamed body once the person may no longer read one of those items. The test host does the same.
- `contributes.sessionlessAccess: [{ table, column }]` lists rows that let a person in without a session (a feed token, say). The server deletes them whenever that person's access is withdrawn: deactivation, revoked credentials, deletion, in every state of the component.
- `person.assistant()` has a shorter list than the person: it may create and update tasks, comments, docs, messages and the component's own items, but may not grant or revoke access, give delegations, delete, edit messages or write audit entries.
- `host.items.text(itemIds)` (needs `content.read_all`) reads the text of any item, private and deleted ones included, up to 200 per call. The new `host.items.textFor(userId, itemIds)` returns only the items that person may read and that are not deleted: use it for an answer to one person.
- The `ItemsIndexed` event says which items' text changed and why: `changed`, `reindex`, `restored`, or `purged` when retention emptied them from the bin (delete what you kept of them). Subscribing to it needs `content.read_all`; with `durable: true` a stopped component gets it once it runs again.
- An item type's resolver can give a dated route (`startsAt`), rich text that becomes the item's references (`index` → `content`), and names a `[[Name]]` link may point at (`named`, `namedByTitle` for plain `[[Title]]` links that no doc answers). `contributes.itemLinks` makes retention purge linked items together.
- `host.net.fetch(url, init)` (needs `network`) reaches https servers on public addresses and returns redirects instead of following them. It passes on only `method`, `headers`, `body` and `signal`, never uses a proxy, and has limits: 30 seconds (`timeoutMs`, at most 5 minutes) and 10 MiB of decompressed body (`maxBytes`, at most 100 MiB), failing with `"timeout"` or `"too_large"`. It reaches a private address only where `COMPONENT_PRIVATE_HOSTS` lists it for that component and port. Site-local and IPv4-translated IPv6 addresses no longer count as public.
- `startTestServer` installs as the owner does (inspect, then install) and takes `privateHosts: ["<component>=<host>:<port>"]`.
