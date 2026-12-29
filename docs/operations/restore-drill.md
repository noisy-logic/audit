# Restore drill and upgrade test

The restore drill proves that a backup taken from a running database restores into an empty database with a fresh data directory, and that the restored instance starts and passes its checks. Run it before every release and after any change to backup, restore, or migrations.

## Prerequisites

- The dev database is up (`bun run db:up`); the scripts create and drop their own `audit_drill_*` and `audit_upgrade_*` databases on `postgres://audit:audit@127.0.0.1:5432`. Set `TEST_DATABASE_URL` to use another server; the scripts then create their databases there.
- PostgreSQL client tools matching the server major version (18) are on `PATH`: `pg_dump`, `pg_restore`, and `psql`. The CLI calls them by bare name.
- `tar` is on `PATH`.

## Run the drill

```sh
bun run drill
```

The drill runs these steps with the CLI, using temporary data directories:

1. `audit migrate` and `audit seed --demo` on the source database.
2. `audit backup` writes a backup directory.
3. `audit restore <dir>` into an empty database and an empty data directory.
4. Compares row counts of every table between source and target, and checks that a fixture file in the file store came back intact.
5. `audit trail verify` on the target.
6. `audit serve` on the target, then checks `/readyz` returns 200.

It exits 0 when every step passes and 1 otherwise. Temporary databases and directories are removed in every case.

## Run the upgrade test

```sh
bun run test:upgrade
```

It runs two upgrades and exits 0 when both pass.

1. **Previous migration set.** It copies `packages/db/drizzle` minus its newest migration folder, migrates and backs up an empty source with that copy (`MIGRATIONS_DIR` points at it), then restores into a fresh database with this build's migrations. It checks that the restore reports the older migration count, migrates forward, verifies the audit log, and reaches `/readyz`. The previous set is derived at run time, so nothing needs regenerating when migrations are added.
2. **Data from v2.1.0.** `scripts/upgrade-fixture/v2.1.0/` is a backup that release took of a workspace holding every kind of data: nested, ordered and restricted docs with grants to people, teams and roles, versions, comments, aliases, properties, daily notes, an imported vault with empty folders, attachments, public, restricted and archived projects, tasks with links, tags and due dates, public and private channels, direct messages, recurring events with a moved occurrence, attendees, reminders and an iCal feed, AI settings with a provider whose key is sealed, conversations, proposals and embeddings, notifications of every kind with preferences, resolved and unresolved links, embeds and links to events, members of every role including a deactivated one, and the audit log. The test restores it with this build, starts the server, and compares with what v2.1.0 answered (`expected.json`):
   - row counts per kind of data;
   - who sees what: for each person, which items show their title, which open, and which projects, channels, calendars, docs and events they list;
   - every link with its source and target, and the backlinks of the probed items;
   - the order of docs in every tree;
   - the assistant's data (`scripts/upgrade-fixture/assistant.ts`): every conversation, message, proposal, setting, preference, usage row, provider and passage, and the proposals' notifications, read column by column, equal what v2.1.0 kept; the provider key is the assistant's secret now; after the first start, a passage whose text the rebuild changed waits for its vector and every other keeps it;
   - no request reaches a provider through restore, migration and first start; the sealed key then still opens when the admin tests the provider (a local mock provider answers only that key, on port 47821);
   - from raw restores of the fixture: digests move with their channel and a delegation, one whose project lost its channel stops and its person is told, an upkeep comment and a digest message become the assistant's; a workspace that never used AI keeps the assistant off and loses nothing; the assistant's first migration makes the schema its move left;
   - project names (v3.0.0): every project takes the address its name gives, the oldest first, also with projects added before the upgrade whose names make the same address or are written in other scripts; every stored link and mention to a task, doc or project opens the same item at the new address (`engineering#34`); task notifications name the task by its project's current name, also after a rename; a project's channel named after its key is named after its address. These checks live in `scripts/upgrade-fixture/names.ts`;
   - the audit log verifies, through `audit trail verify` and the API;
   - the sign-in credentials v2.1.0 issued (`auth.json`: TOTP secrets, backup codes, a passkey's key, a trusted-device cookie, a reset link, a session cookie), through the HTTP API: password plus TOTP signs in; an unused backup code works once and the one used in v2.1.0 never; the passkey signs in; TOTP turns off and on again; the trusted device skips the second step and counts as one; the reset link sets a new password once; a v2.1.0 session cookie no longer signs in; the deactivated person, who holds all of these, gets in by none of them;
   - after `audit rotate-secret` to a new `AUDIT_SECRET_KEY`: TOTP, the passkey and the sealed AI key still work, and the trusted device is asked for the second step again (its cookie was signed with the old key).

   These checks run as several browsers, each from its own address (`X-Forwarded-For` with `TRUST_PROXY=true`), so per-address sign-in limits never decide an outcome.

   Both this test and the generator use the mock provider's fixed port. Runs from several checkouts on one machine take turns through a lock on `/tmp/audit-upgrade-mock-openai.lock` (with `flock`); a waiting run says so and gives up after 15 minutes.

   A failure lists each difference. The checks live in `scripts/upgrade-fixture/assertions.ts`; a change that moves or converts data updates the queries and probes there, never `expected.json`.

If the restore format changes, update `scripts/upgrade-test.ts` and this page together.

### Regenerate the v2.1.0 fixture

```sh
bun scripts/upgrade-fixture/generate.ts
```

Only needed when the fixture must hold a kind of data or a credential it lacks. The script checks out the `v2.1.0` tag into a temporary worktree, runs that release's server against a throwaway database, fills it through the release's own API (and its job queue for the hourly and daily reminders), reads what everyone sees into `expected.json`, and keeps the release's `audit backup` in `scripts/upgrade-fixture/v2.1.0/`. It refuses to write a fixture in which any counted kind is empty. It takes about four minutes, most of it waiting for an event reminder and the debounced embedding jobs, and needs the `v2.1.0` tag locally (`git fetch --tags`).

## Backup and restore reference

```sh
audit backup [--out <dir>] [--age-recipient <age1…>]...
audit restore <path> [--force] [--age-identity <file>]
```

- A backup is a directory `audit-backup-<timestamp>/` with `database.dump` (pg_dump custom format), `files.tar` (the local file store), and `manifest.json` (format, creation time, app version, migration names, file checksums, encryption recipients).
- `--out` defaults to `BACKUP_DIR`, or `<DATA_DIR>/backups`.
- `--age-recipient` may be repeated. Both archives are then age-encrypted and the checksums cover the encrypted bytes. Restore needs `--age-identity <file>` for encrypted backups.
- S3 file stores are not archived; back up the bucket with the provider's tooling. The manifest records `driver: "s3"` with `skipped: true`.
- `restore` refuses a non-empty database or a non-empty file store unless `--force` is given. With `--force`, every non-system schema and the file store are replaced.
- Before changing anything, restore checks every checksum and that the backup's migrations are a prefix of this build's migrations. A backup from a newer build is refused.
- Restore migrates forward, records `backup.restored` in the audit log, and then verifies the chain.

Exit codes: 0 success; 1 usage error, refusal, or runtime error; 2 integrity failure (checksum mismatch, migration mismatch, or a broken audit log).

Every backup records `backup.created` in the audit log after the dump, so that entry is not in that backup's dump.

## Stale-backup warning

`audit serve` prints a warning when `BACKUP_DIR` is set (or the default backup directory exists) and no backup in it is newer than 24 hours. Set `BACKUP_DIR` in deployments so the warning is active.

## Account recovery

```sh
audit create-owner --email <address> [--name <name>] [--workspace <name>]
audit reset-password <email>
```

Both print a one-time password link that is valid for 24 hours. `create-owner` creates the workspace when none exists, creates an owner, or promotes an existing member. Creating the workspace works as the setup page does with no component chosen: it waits for a setup running on a server to finish (and then adds the owner to that workspace), and first removes the components a setup whose server stopped part way had turned on. Neither command accepts a password on the command line.

## Search and embeddings

```sh
audit reindex   # rebuilds the search index and prints the number of entries updated
audit component assistant reembed   # queues embedding for every item; the running server processes the queue
```

## CI

The test job needs `pg_dump`, `pg_restore`, and `psql` for PostgreSQL 18 installed on the runner, because the backup and restore tests call them. The `pgvector/pgvector:pg18` service container does not provide them.

The `upgrade` job installs them from the PostgreSQL apt repository and runs `bun run test:upgrade` on every pull request; it takes under a minute after the install.

## Refreshing the drill after a schema change

Nothing needs refreshing: the drill builds its source from the current migrations and seed. If a migration makes the seed fail, fix the seed in the same change.
