# Publishing and updating

## Build

```sh
bun packages/component-sdk/src/build.ts path/to/component             # → components/dist/<id>-<version>.zip
bun packages/component-sdk/src/build.ts path/to/component --out /tmp/packages
```

The builder checks the manifest as the server does, bundles `src/server.ts` with its dependencies
into one module, copies the migrations, and writes the zip. The same sources always give the same
bytes. A package may be at most 25 MB packed and 100 MB unpacked, with at most 5,000 files, and
may not contain links or paths outside itself.

## Install

The server installs zips from its `COMPONENTS_DIR`. The container image builds every folder under
the repository's `components/` there. Uploading a zip through the app works only when the server
sets `COMPONENT_UPLOADS=true`.

The owner installs in two steps:

1. **Inspect.** The server checks the package and shows the owner its manifest, its SHA-256 hash
   and each permission in `permissions`, explained in their language, with what an update adds to
   the installed version (`POST /api/admin/components/inspect` with `{ file }` for a bundled zip,
   `POST /api/admin/components/upload/inspect` for an upload). Nothing is stored yet.
2. **Install.** The owner sends back that hash and the permissions they accepted, and confirms
   with their password (`POST /api/admin/components/install` with `{ file, sha256, permissions }`,
   or the upload with the fields `sha256` and `permissions`). A package whose hash differs, or
   that asks for a permission the owner did not accept, is refused; the password confirmation is
   not used up by that refusal.

Write each permission's purpose in your component's description: the owner decides on what the
inspect step shows. The permissions are checked by the host API, not a sandbox.

On install the server runs the migrations, registers the item types, permissions, roles and
notification kinds, starts the component, and checks its code against its manifest. A component
whose required services are missing is _blocked_ until they are there.

## Versions

- `version` follows semantic versioning. Installing a higher version is an update; a lower one is
  refused.
- `engines.audit` must have an upper bound (`>=2.0.0 <4`): the host API may change at a major
  version of Audit.
- A service's version (`provides`) follows semantic versioning too. Consumers name a range; a
  major version means its functions changed.

## Update

An update stops the old version, runs only the new migrations, and starts the new version. If a
migration fails, nothing changes and the old version keeps running. If the new version fails to
start after its migrations ran, the component is turned off, because the old code may not fit
the new tables.

- Never edit a migration that shipped; add a new file. A changed file is refused.
- An update that asks for a permission in `permissions` the installed version did not have is
  refused until the owner inspects it and accepts it; the installed version keeps running.
- An update that adds a permission to a role people already hold waits for the owner to confirm.
- Its items, settings, secrets and links stay.

## Turn off, uninstall, purge

- **Turning off** stops it. Its items are hidden; its data, settings and links stay; its jobs wait.
- **Uninstalling** removes the package. Its data stays, so installing it again brings it back.
- **Purging** (after uninstalling) deletes its schema, items, notifications, roles, permissions,
  settings, secrets, delegations and the links people wrote to its outside things. The owner types
  its id to confirm.

A person's data in its `personalData` tables is exported and deleted with them in every state
until the purge. The rows of its `sessionlessAccess` tables go whenever the person's access is
withdrawn, in every state until the purge.
