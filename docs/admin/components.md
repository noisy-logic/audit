# Components

Components add features to the workspace, such as a mail client. Only the workspace **owner**
manages them, under **Admin → Components**.

::: danger An installed component can do anything the server can
A component runs inside the server with its full rights: it can read and change every project,
doc, chat and account, read the server's secrets, and contact any host. The permissions it lists
are checked by the host API, not a sandbox: without `content.read_all`, `assistant` or `network` the host
refuses those calls, the others say what its author says it does, and its code can still do anything
the server can. Install only components you trust as much
as the server itself. See [0004](../decisions/0004-components.md).
:::

## Where components come from

- **Bundled**: packages shipped with the server, in the folder `COMPONENTS_DIR` (`/app/components`
  in the container image). They can always be installed. Those with a reserved id (below) are the
  **official components**, such as the [calendar](calendar.md), the [assistant](assistant.md) and
  the [graph](graph.md). A new workspace has none of them until you choose them; an upgraded one
  keeps those it was using, on.
- **Uploaded**: a package (`.zip`, at most 25 MB) you upload. Refused unless the server sets
  `COMPONENT_UPLOADS=true`; leave it off unless you need it.

Some ids are reserved for bundled packages: those of the built-in features (`assistant`,
`calendar`, `graph`) and of the official components (`mail`, `github`, `auth-better-auth`,
`auth-password-api`, `auth-oidc`), bundled here or not, every id a package in the bundled
folder carries, and the id of a component installed from there. An upload with one of them is
refused, so it can neither take the place of what the server brings nor its data.

## Choosing them at setup

The setup page lists the official components, in your browser's language, with what each is for
and the permissions it asks for. Those you choose are installed, migrated and started together
with the workspace: if one fails to start, or the workspace cannot be made, none of them stays and
no workspace is made, and the page names the component that failed; try again with or without it.
Sign-in providers are not offered there: they take effect at the next start and need their settings
first. Choose none for a minimal workspace; with `COMPONENTS=false`, choosing one is refused. The
audit log records each chosen component's installation in the same step as the workspace, and what
was chosen (`components.chosen_at_setup`).

Until someone chooses them, nothing of the official components is in the database: a server that
starts on a database nobody has set up removes what the core migrations made for the calendar,
the assistant and the graph. It never removes anything once a workspace, a person or a package
exists, or when any of their tables holds a row (a restore under way): it logs an
error instead. A setup whose server stopped part way is undone at the next start, unless another
server is running a setup at that moment. `audit create-owner` on a database with no workspace
sets up as the page does with no component chosen: it waits for a setup running on a server (then
adds the owner to its workspace) and undoes one whose server stopped first.

Later, **Admin → Components** lists the official components that came with the server and whether
each is installed (`GET /api/admin/components/official`). Installing one takes its package from
the bundled folder, as below.

## Install and update

First you review the package: its name, version, hash and each permission it asks for, explained
in your language. Installing or updating takes exactly that package (by its hash) and the
permissions you accepted. An update asking for a permission the installed version did not have is
refused until you accept it, and the installed version keeps running meanwhile. The audit entries
`component.installed` and `component.updated` name the permissions, and an update the new ones
(`added`). A bundled component the server took over from a built-in feature at an upgrade shows
when (`adoptedAt`) and its permissions in the component list: review them there. Once a component
started, its code cannot register anything its manifest does not declare.

Installing asks for your password again (an account without a password enters a code from its
authenticator app instead). The package and your consent are checked first: a package that is not
the one you reviewed, or that asks for a permission you did not accept, is refused without using
up that confirmation. The server then:

1. checks the package: no paths outside the package, links or encrypted files, at most 100 MB
   unpacked, a valid manifest, and an `engines.audit` range this server is in;
2. stores it in the database, so backups and every server instance have it;
3. creates the component's own database schema (`component_<id>`) and runs its migrations;
4. enables it and starts it.

Installing a newer version of an installed component updates it: the old version stops, the new
version's migrations run, and the new version starts. If a migration fails, nothing changes and
the old version keeps running. If the new version fails to start after its migrations ran, it is
left **disabled** with the error, because the old version may not work with the changed schema;
install a fixed version. A component you turned off stays off through an update, and runs the new
version once you turn it on. Going back to an older version is refused.

A component that fails to start is marked **failed** with its error message, and is tried again at
the next server start. The rest of the workspace keeps working.

## Enable, disable, uninstall, purge

- **Disable** stops it: its pages, routes, background work and schedules stop; jobs waiting for it
  are kept and run once it is enabled again. Enabling asks for your password again. Disabling, enabling, uninstalling or purging a
  component whose permissions people hold makes their open sessions check their rights again. The items it
  added to the workspace and its own kinds of notification are hidden from everyone (search, links,
  backlinks, the inbox) until it is enabled again.
- **Uninstall** removes its code. Its data (its schema, secrets, items and notifications) stays,
  hidden, in case you install it again.
- **Purge** deletes an uninstalled component's schema and secrets for good, with the items it added
  to the workspace (and the comments, links and grants on them), its notifications and everyone's
  settings for them. Type the component's id to confirm. The items and notifications of a built-in
  feature (such as calendar events) count as its official component's, adopted or installed later;
  never as those of someone else's package holding its id.

Every step is recorded in the audit trail as `component.installed`, `component.migrated`,
`component.enabled`, `component.activated`, `component.updated`, `component.failed`,
`component.disabled`, `component.uninstalled`, `component.purged` or `component.events.retried`. A
bundled component taking over a built-in feature's data at start leaves `component.adopted`, by
the system; if the server stops right after the take-over, the entry is written at its next
start. If an uploaded package already holds that feature's id, the take-over is refused: the
server starts without the feature, logs an error at every start, leaves that package disabled with
the reason and records `component.adoption_refused` once. Uninstall and purge that package (its
schema, which then holds the feature's data, is kept) and restart. Entries a component writes
itself are named `component.<id>.<action>`.

## Events a component missed

Components can ask for app events (a project created, a task changed) to be kept for them. Those
wait in a queue per component while it is disabled, failed or blocked, and it gets them once it
runs again. An event its code fails on is tried again for about two hours; after that it stays in
the queue with its error and the component's list entry says so. Once the component is fixed, put
it back (`POST /api/admin/components/<id>/events/retry`, with an `eventId` or for all of them);
`GET /api/admin/components/<id>/events` lists them. Purging the component drops its queue.

## What components may do for people

A component may ask a person to let it act for them in its background work (for example to sync
their calendar). Each person lists the ones they gave at `GET /api/delegations` and revokes one with
`POST /api/delegations/<id>/revoke`. An owner or admin lists everyone's at
`GET /api/admin/delegations` (`?userId=` for one person) and revokes any with
`POST /api/admin/delegations/<id>/revoke`. Every revocation is recorded as
`component.delegation.revoke`, under whoever revoked it.

## Several server instances

A change takes effect on the instance that handled it; other instances apply it when they restart.

## Safe mode

If a component keeps the workspace from working, start the server with `COMPONENTS=false`. No
component loads; the list still shows them, and you can disable or uninstall the culprit.

## API

`GET /api/setup/components` lists the official components the setup offers (until the workspace
exists) and `POST /api/setup` takes the chosen ones in `components`;
`GET /api/admin/components/official` lists them for the owner, with their state here;
`GET /api/admin/components` lists installed and bundled components;
`POST /api/admin/components/inspect` (a bundled package) and `/upload/inspect` (an uploaded one)
show what a package asks for; `POST /api/admin/components/install`, `/upload` and
`/:id/enable|disable|uninstall|purge` manage them. See the
[endpoint table](../api/endpoints.md).
