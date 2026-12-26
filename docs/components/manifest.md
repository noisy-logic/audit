# The manifest

`audit-component.json` sits at the root of the package. It is typed by
`@audit/component-sdk/manifest` (`ComponentManifest`). The server refuses keys it does not know,
refuses `manifestVersion` 1, and refuses a component whose code registers something different
from what the manifest declares. A test checks that this page names every field of those types.

## Top-level fields

| Field                           | Required | What it is                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manifestVersion`               | yes      | Always `2`.                                                                                                                                                                                                                                                                                                                                                                                             |
| `id`                            | yes      | Lowercase letters, digits and `-`, starting with a letter, at most 40 characters. Names the schema (`component_<id>`), routes (`/api/components/<id>/…`), public hooks (`/hooks/<id>/…`) and pages (`/x/<id>/…`). Never change it.                                                                                                                                                                      |
| `name`                          | yes      | Shown to people.                                                                                                                                                                                                                                                                                                                                                                                        |
| `version`                       | yes      | Semantic version, such as `1.2.0`. A higher version installs as an update; a lower one is refused.                                                                                                                                                                                                                                                                                                      |
| `description`                   | yes      | One text, or one per language: `{ "en": "…", "pt-BR": "…" }`. `en` is the fallback.                                                                                                                                                                                                                                                                                                                     |
| `author`, `homepage`, `license` | no       | Shown to the owner.                                                                                                                                                                                                                                                                                                                                                                                     |
| `icon`                          | no       | A [Lucide](https://lucide.dev) icon name.                                                                                                                                                                                                                                                                                                                                                               |
| `engines`                       | yes      | `{ "audit": ">=2.0.0 <4" }`: the Audit versions it runs on. The range needs an upper bound.                                                                                                                                                                                                                                                                                                             |
| `phase`                         | no       | `boot` loads it before the server listens (sign-in providers), from the bundled folder only. `ready`, the default, after.                                                                                                                                                                                                                                                                               |
| `server`                        | no       | The built server module in the package, usually `server.js`.                                                                                                                                                                                                                                                                                                                                            |
| `web`, `style`                  | no       | The built browser module and stylesheet. The web half is being rewritten; see the [index](index.md).                                                                                                                                                                                                                                                                                                    |
| `migrations`                    | no       | A folder of `*.sql` files, run once each, in name order, in the component's schema.                                                                                                                                                                                                                                                                                                                     |
| `permissions`                   | yes      | What it will do, shown before install: `members.read`, `content.read`, `content.write`, `content.read_all` (every item's text as the system), `assistant` (edits as the AI for a person), `network`, `secrets`, `notifications`, `media`. `content.read_all`, `assistant` and `network` are enforced (`host.items.text` and `ItemsIndexed`, `person.assistant()`, `host.net.fetch`); the others inform. |
| `requires`                      | no       | Services it cannot run without: `{ "rooms.availability": "^1.0.0" }`. Without them it is _blocked_, not failed, and starts when they appear.                                                                                                                                                                                                                                                            |
| `optional`                      | no       | Services it uses when they are there, same form.                                                                                                                                                                                                                                                                                                                                                        |
| `provides`                      | no       | Services it offers: `{ "<own id>.<name>": "1.2.0" }`, the exact version.                                                                                                                                                                                                                                                                                                                                |
| `contributes`                   | no       | Everything it adds; see below.                                                                                                                                                                                                                                                                                                                                                                          |
| `csp`                           | no       | Origins its web module needs, per directive (`connect-src`, `img-src`, `media-src`, `frame-src`); `https:` and `wss:` only.                                                                                                                                                                                                                                                                             |
| `permissionsPolicy`             | no       | Browser features its pages use: `camera`, `microphone`, `display-capture`.                                                                                                                                                                                                                                                                                                                              |

## `contributes`

Every key is optional. What the server module registers must be exactly what these declare.

| Key             | What it adds                                                                                                                                                                                               | Registered with                     |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `navigation`    | Entries in the sidebar: `{ page, label, icon }`.                                                                                                                                                           | —                                   |
| `pages`         | Pages under `/x/<id>`: `{ path, title, layout? }`.                                                                                                                                                         | —                                   |
| `settings`      | Forms the host renders, checks and stores: `{ workspace?, user?, project? }`, each a list of fields (below).                                                                                               | read with `host.settings`           |
| `commands`      | Command palette entries: `{ id, title, keywords? }`.                                                                                                                                                       | —                                   |
| `slashCommands` | Entries in the editor's `/` menu, same form.                                                                                                                                                               | —                                   |
| `docBlocks`     | Blocks it renders inside docs: `{ type, title }`.                                                                                                                                                          | —                                   |
| `search`        | `{ title }`: its own group in search results.                                                                                                                                                              | `host.search.provide`               |
| `ranker`        | `true`: it reorders core's search hits.                                                                                                                                                                    | `host.search.rank`                  |
| `itemTypes`     | Its kinds of items, stored as `<id>:<name>`: `{ name, title, icon, container?, linkable?, searchable? }`.                                                                                                  | `host.items.define`                 |
| `notifications` | Kinds of notification, each with its own switch for every person: `{ kind, title }`.                                                                                                                       | —                                   |
| `permissions`   | Its permissions, `<id>:<name>`: `{ name, scope, grantable, defaultRoles, title, description? }`.                                                                                                           | —                                   |
| `roles`         | Roles over its own permissions only: `{ name, title, description?, permissions }`.                                                                                                                         | —                                   |
| `links`         | Outside things it recognises by address: `{ id, title, patterns }`, patterns in [URLPattern](https://developer.mozilla.org/docs/Web/API/URL_Pattern_API) syntax. One pattern belongs to one component.     | `host.links.provide`                |
| `hooks`         | Before-hooks it uses, from the list below.                                                                                                                                                                 | `host.hooks.before`                 |
| `transformers`  | Value transformers it uses: `search.results`.                                                                                                                                                              | `host.hooks.transform`              |
| `events`        | `{ subscribe?, emit? }`: events it handles (`{ type, durable? }`) and its own events (names, published as `<id>:<name>`).                                                                                  | `host.events.on`                    |
| `jobs`          | Background jobs: `{ name, schedule? }`, the schedule a UTC cron with five fields.                                                                                                                          | `host.jobs.handle`                  |
| `cli`           | Operator commands, `audit component <id> <name> [args…]`: `{ name, description }`.                                                                                                                         | `host.cli.command`                  |
| `seed`          | `true`: it adds demo data when the workspace is seeded.                                                                                                                                                    | `host.seed`                         |
| `signIn`        | `true`: it is a sign-in provider, registered under its id. Needs `"phase": "boot"`.                                                                                                                        | `host.auth.provider`                |
| `aliases`       | Public paths outside `/hooks/<id>` that must not change: `{ path }`. One path belongs to one component.                                                                                                    | `host.http.hook` with the same path |
| `personalData`  | Its tables holding a person's data: `{ table, column }`. Exported with the person and deleted with them, also while it is turned off.                                                                      | —                                   |
| `itemLinks`     | Columns that name another of its items besides its parent: `{ table, parent, child }`, such as an edited occurrence's series. Retention purges linked items together, or keeps them all while one is live. | —                                   |

### Setting fields

Each field of a `settings` form is `{ key, label, help?, type, default?, options?, required? }`.

| `type`                         | Value                                                              |
| ------------------------------ | ------------------------------------------------------------------ |
| `boolean`                      | `true` or `false`                                                  |
| `string`                       | text up to 1,000 characters                                        |
| `text`                         | text up to 20,000 characters                                       |
| `number`                       | a finite number                                                    |
| `select`                       | one of `options` (`{ value, label }`)                              |
| `multiselect`                  | a list of `options` values                                         |
| `url`                          | an `http` or `https` address                                       |
| `secret`                       | text, stored encrypted, never sent back to a browser; no `default` |
| `member`, `project`, `channel` | the id of one the person changing it may see                       |

The workspace's form is changed by people with the workspace settings right (owners and admins);
the owner alone for a `phase: "boot"` component. A project's form needs that project's settings
right. A person's form is theirs alone.

### Before-hooks

`message.beforeCreate`, `message.beforeUpdate`, `task.beforeCreate`, `task.beforeUpdate`,
`doc.beforeCreate`, `doc.beforeUpdate`, `file.beforeStore`, `invite.beforeCreate`.
`auth.beforeSignIn` is reserved for sign-in providers.

### Events a component may handle

Core's events by name: `MembersChanged`, `InvitesChanged`, `TeamsChanged`, `RolesChanged`,
`WorkspaceUpdated`, `ProfileUpdated`, `BacklinksChanged`, `TagsChanged`, `ProjectChanged`,
`BoardChanged`, `TaskChanged`, `CommentChanged`, `DocChanged`, `ChannelChanged`, `MessageChanged`,
`ComponentsChanged` (all of `SUBSCRIBABLE_EVENTS` in `@audit/domain/components/hooks`). Another
component's events as `<component id>:<name>`, and the built-in calendar's as `calendar:event.changed`
and `calendar:calendar.changed` (`data.kind` says what changed).
