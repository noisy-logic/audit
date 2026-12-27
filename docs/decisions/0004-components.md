# 0004 — Components: trusted packages that extend the app

Status: accepted · 2026-12-24

## Context

Some features belong to a few workspaces only (a mail client first), and should not grow the core
app for everyone. They need what core features have: their own tables, routes, background jobs,
notifications, search results, a page in the web app. They also need to be installed and updated
by the person who runs the workspace, without rebuilding the image.

## Decision

**A component is a package the owner installs, trusted like the server itself.** It is a zip with
`audit-component.json` at its root (the manifest, typed by `@audit/component-sdk/manifest`), an
optional server bundle, web bundle and stylesheet, and optional SQL migrations. The server module
default-exports `defineServer({ activate })` and gets a host API (`@audit/component-sdk/server`)
of promises and plain data: its own database schema, sealed secrets, members and permission
checks, routes and hooks, jobs and schedules, domain events, notifications, realtime pushes,
search results, audit entries, and a public-address check.

### No sandbox

**An installed component can do anything the server can**: read and change every table, read
`AUDIT_SECRET_KEY` from the environment, contact any host, run any code as the server process. The
host API makes the right thing easy; it does not stop the wrong one. The permissions a manifest
lists (`members.read`, `network`, …) inform the owner before installing; they restrict nothing.

A sandbox was considered and rejected for now. Bun has no isolation primitive cheaper than a
separate process; a process per component with an RPC host API would double the memory of a small
instance and put every query behind serialization, and a real boundary would also need its own
database login, outbound network policy and file system jail, which the deployment templates cannot
assume. Obsidian plugins work the same way: the trust decision is the install, and the owner makes
it with full information. A sandbox can be added later behind the same promise-based API, which was
designed so that a component never holds a server object.

Because of that, only the workspace **owner** manages components (`components.manage`), confirms
installing, updating and enabling with their password again (or a two-factor code for an account
without a password; passkeys need a browser ceremony and are refused), and **uploading packages is
off** unless the server sets `COMPONENT_UPLOADS=true`. Packages bundled with the image, in
`COMPONENTS_DIR`, can always be installed: they come from whoever built the image.

### Bytes in Postgres

The package itself is stored in the `components` table with its SHA-256. Backups contain it, and
every instance can load it without a shared disk. At start each enabled component is unpacked to
`${DATA_DIR}/components/<sha256>/`, after checking the stored bytes against the stored hash, and
imported from there; folders no enabled component uses are removed. `DATA_DIR` may be empty after
a container restart.

### Its own schema

Each component gets the Postgres schema `component_<id with - as _>`. Its migrations run with the
owner login (`DATABASE_MIGRATOR_URL`), all pending files of one version in one transaction under an
advisory lock, each file once, recorded with its hash in `component_migrations`. The runtime login
`audit_app` gets data rights on that schema only, through grants made after each run. `host.db`
runs as `audit_app` with the component's schema first on the search path, set per transaction
(`set_config(..., true)`), so the path never stays on a pooled connection the app uses.

Uninstalling keeps the schema and the secrets; purging, a separate command confirmed by typing the
id, drops them.

### Lifecycle

Install checks the package (paths, sizes, manifest, engine range, id clash), stores it, migrates,
enables and activates it; each step writes an audit entry. An update deactivates the old version
and migrates; a failed migration rolls back and the old version runs again, while a new version
that fails to start after its migrations ran is left disabled with the error, since the old code
may not fit the new schema. A component that fails to import or activate is marked failed with its
message; the server and the other components go on. `COMPONENTS=false` is a safe mode in which
nothing loads and the list still works.

Every call into a component is time-limited and caught: a route that throws answers 500 and is
logged with the component id; one that hangs answers 504. An activation that hangs is reported
failed, its host refuses every call from then on, and a stop function it returns later is still
called. Request bodies are capped (10 MiB for routes unless a route asks for more, up to 100 MiB;
1 MiB for hooks), and `host.db` transactions carry a statement and idle-transaction timeout, so a
hung handler cannot hold the app's pooled connections.

Jobs of all components share one pg-boss queue, with retries and backoff. A few run at a time,
at most one per component, so one component's slow jobs hold up only itself. A job of a component
that is not running is put back for later (marked `parked`, and only those are released when it
returns, so a job's own `startAfter` holds); a run its schedule sent is dropped instead, so
schedules of a stopped component do not pile up. A parked copy keeps the job's singleton key, and
its id is derived from the job's: parking happens before pg-boss marks the job done, so if the
process dies in between, the retry parks under the same id and pg-boss adds nothing.

A time limit cannot stop a promise, so a handler gets an `AbortSignal`, aborted at its limit and
when the component stops. Until the handler settles it keeps the component's job slot, so no retry
of it runs beside it; one that ignores the signal is let go 4 minutes later (well within pg-boss's
15-minute expiry), logged and noted on the component for the owner, since only a restart ends it.

Lifecycle changes take a lock and, once they hold it, run to the end even if the owner's browser
goes away: a half-done enable could otherwise leave a disabled component running, and a half-done
update its old code on a migrated schema. The password check runs under the same lock, so
parallel guesses are counted one by one. Components start after the server listens, so readiness
never waits for them, and the engine range is checked again at every start.

### Errors outside the host's calls

A component's own timers and sockets run outside any call the host makes, so `withTimeout` cannot
catch their errors, and an unhandled rejection or exception would end the process. With a restart
policy the same component would load again and end it again, and only shell access (to set
`COMPONENTS=false`) would break the loop. So while some component's server code is loaded
(starting, running, or still settling after a timed-out activation), the server registers
`unhandledRejection` and `uncaughtException` listeners that log the error and keep running, and it
removes them when the last one stops. With none loaded, or with `COMPONENTS=false`, it does not: an
unhandled error is then a fault in the app itself, whose state can no longer be trusted, and ending
the process is the safe answer. The trade-off is that while a component runs, an app fault of that
kind no longer restarts the server; the log names it.

### Per instance

Enabling, disabling and updating take effect on the instance that handled the request; other
instances pick the change up at their next start. This matches the in-process event bus, which a
second instance would bridge with `LISTEN`/`NOTIFY` the same way.

## Consequences

- The security of a workspace with components is the security of its least careful component. The
  admin guide says so where the owner installs one.
- Components depend on the host API, not on the app's libraries; the API's types are the contract
  (`packages/component-sdk/src`), and changes to it need the same care as a database migration.
- The dependency rule allows a computed `import()` in infrastructure only, where the runtime loads
  a component's bundle by its path.
- CSP and Permissions-Policy take what enabled components add: `https:`/`wss:` origins without a
  wildcard for every host, for `connect-src`, `img-src`, `media-src` and `frame-src`; never
  `script-src`. Component web bundles are served from the app's own origin.

## Amendment: API version 2 (December 2026)

The rules above still hold; version 2 of the API changes how a component meets the app.

- **The manifest declares, the code implements.** `audit-component.json` (`manifestVersion: 2`)
  lists everything a component registers: item types, notification kinds, permissions and roles,
  hooks, transformers, events (and whether each subscription is durable), jobs, operator
  commands, demo data, aliases, services it provides or requires, and settings forms. After
  `activate` the host compares what the code registered with the manifest and refuses to run a
  component whose registrations differ. Version 1 packages are refused, also when already
  installed: they are marked failed until their version 2 package is installed.
- **Two phases.** Every enabled component's `register` (handlers only, no I/O) runs before any
  `activate`, and components activate in dependency order. A component whose required service no
  running component provides (or provides at a version outside its range) is `blocked`, not
  failed, and starts once its provider does. A service call is time limited and rejects with
  `ServiceUnavailable` once its provider stops; the consumer stays up.
- **Boot phase.** A bundled component with `phase: "boot"` (an auth provider) starts before the
  server listens; uploads may not use it. This replaces "components start after listen" for those
  components only.
- **Acting for people.** Core services (items, tasks, docs, chat, projects, files, people,
  references, tags) run the app's own commands as an actor `component { componentId,
  onBehalfOf }`, with the person's rights limited to an allowlist of commands and to the AI's
  workspace rights plus the component's own permissions. The person comes from a handle only the
  host makes: the signed-in person of a request, a stored delegation (rechecked on every use:
  not revoked, still active, meeting the two-factor policy), or the component itself, which may
  only touch its own item types. AI edits made through a component are recorded as the AI's. The
  audit log shows the component next to the person.
- **One transaction.** `host.transaction` runs the component's SQL and core services on one
  connection; core's statements run with core's search path, so a component table named like one
  of core's is never the one core reads or writes.
- **Hooks and durable events.** Before-hooks from a closed catalogue run on the outermost command
  only, after a first permission check and before the transaction, never on a replay; their
  answer may change editable fields only and is decoded and authorized again. Content hooks that
  fail are skipped; invite and sign-in hooks that fail refuse. Durable subscriptions get events
  from rows of a queue per component written in the command's own transaction, handed over
  under a lease the delivering instance renews: at least once, with the event's id, in commit
  order per item, also after a crash (resumed once the lease runs out, about 10 s) and while the
  subscriber is stopped. An event that fails 20 times waits for the owner to retry it.
