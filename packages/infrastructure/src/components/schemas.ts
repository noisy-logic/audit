/**
 * Each component's own Postgres schema, managed through the owner login (DATABASE_MIGRATOR_URL):
 * its migrations, the app role's grants on it, adopting a built-in feature's data, and dropping it
 * on purge. Component migrations are plain SQL files with several statements, which need the simple
 * query protocol, so this adapter uses Bun's client rather than the app's pool.
 */
import {
  type AdoptOutcome,
  ComponentMigrationFailed,
  type ComponentMigrationFile,
  ComponentSchemas,
} from "@audit/application/components/ports"
import { AppConfig } from "@audit/application/shared/config"
import { componentSchemaName } from "@audit/domain/components/manifest"
import { SQL, type TransactionSQL } from "bun"
import { Effect, Layer, Redacted } from "effect"
import { makeSecrets } from "../crypto.ts"
import { APP_ROLE } from "../database.ts"

const lockKey = (id: string) => `audit:component:${id}`

/**
 * Held by a setup on whichever instance runs it, for as long as it runs. Not `audit:setup`, which
 * the workspace's own transaction takes inside it.
 */
const SETUP_LOCK = "audit:components:setup"

/**
 * Why the database is not one nobody has set up, or `null` when it is: a workspace, a person or a
 * package that is not a bundled one. (The audit trail is no sign: the system writes entries before
 * anyone sets up.) The locks wait for a setup or a restore writing those tables to commit, so its
 * rows count.
 */
const usedBy = async (tx: TransactionSQL): Promise<string | null> => {
  await tx`lock table public.workspace, public."user", public.components in share mode`
  const [state] = await tx<{ workspace: boolean; people: boolean; packages: boolean }[]>`
    select exists (select 1 from public.workspace) as workspace,
      exists (select 1 from public."user") as people,
      exists (select 1 from public.components where source <> 'bundled') as packages`
  if (state?.workspace === true) return "the workspace exists"
  if (state?.people === true) return "people exist"
  if (state?.packages === true) return "a package was installed"
  return null
}

/**
 * The first table of `schema` that holds a row, or `null`. Its tables stay locked until the
 * transaction ends, after waiting for whoever writes them to commit.
 */
const tableWithRows = async (tx: TransactionSQL, schema: string): Promise<string | null> => {
  const tables = (
    await tx<{ name: string }[]>`
      select format('%I.%I', schemaname, tablename) as name
      from pg_tables where schemaname = ${schema} order by tablename`
  ).map((table) => table.name)
  if (tables.length === 0) return null
  await tx.unsafe(`lock table ${tables.join(", ")} in access exclusive mode`)
  for (const table of tables) {
    const [row] = await tx.unsafe<{ used: boolean }[]>(
      `select exists (select 1 from ${table}) as used`,
    )
    if (row?.used === true) return table
  }
  return null
}

/**
 * Why a database nobody has set up still may hold someone's data for the component, or `null`
 * when it holds none: what `usedBy` finds, or a row in any table of its schema.
 */
const keptBy = async (tx: TransactionSQL, schema: string): Promise<string | null> => {
  const used = await usedBy(tx)
  if (used !== null) return used
  const table = await tableWithRows(tx, schema)
  return table === null ? null : `${table} holds rows`
}

/**
 * Bounds for the owner's transaction: a table lock it waits for (another session holding the
 * component's tables) fails it after 10 seconds, and a migration may run 10 minutes. Without
 * them a blocked change would hold the lifecycle lock for good.
 */
const BOUNDS = "set local lock_timeout = '10s'; set local statement_timeout = '10min'"

/** What the app role may do in a component's schema: use its data, never change its shape. */
const grants = (schema: string) => [
  `grant usage on schema "${schema}" to ${APP_ROLE}`,
  `grant select, insert, update, delete on all tables in schema "${schema}" to ${APP_ROLE}`,
  `grant usage, select, update on all sequences in schema "${schema}" to ${APP_ROLE}`,
  `grant execute on all functions in schema "${schema}" to ${APP_ROLE}`,
  `alter default privileges in schema "${schema}" grant select, insert, update, delete on tables to ${APP_ROLE}`,
  `alter default privileges in schema "${schema}" grant usage, select, update on sequences to ${APP_ROLE}`,
  `alter default privileges in schema "${schema}" grant execute on functions to ${APP_ROLE}`,
]

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * Runs the files not yet recorded for the component, in name order with its schema first on the
 * search path, then grants the app role its schema. A recorded file whose hash differs fails.
 * Returns the names it ran.
 */
const runPending = async (
  tx: TransactionSQL,
  id: string,
  files: ReadonlyArray<ComponentMigrationFile>,
): Promise<ReadonlyArray<string>> => {
  const schema = componentSchemaName(id)
  await tx.unsafe(`create schema if not exists "${schema}"`)
  const applied = new Map(
    (
      await tx<{ name: string; hash: string }[]>`
        select name, hash from public.component_migrations where component_id = ${id}`
    ).map((row) => [row.name, row.hash]),
  )
  const ran: Array<string> = []
  for (const file of files) {
    const hash = applied.get(file.name)
    if (hash === file.hash) continue
    if (hash !== undefined) {
      throw new Error(`${file.name} changed since it ran; add a new migration instead`)
    }
    await tx.unsafe(`set local search_path = "${schema}", public`)
    try {
      await tx.unsafe(file.sql)
    } catch (error) {
      throw new Error(`${file.name}: ${message(error)}`, { cause: error })
    }
    await tx`
      insert into public.component_migrations (component_id, name, hash)
      values (${id}, ${file.name}, ${file.hash})`
    ran.push(file.name)
  }
  await tx.unsafe(`set local search_path = public`)
  for (const statement of grants(schema)) await tx.unsafe(statement)
  return ran
}

export const componentSchemasLayer = Layer.effect(
  ComponentSchemas,
  Effect.gen(function* () {
    const config = yield* AppConfig
    const secrets = makeSecrets(config.secretKey)
    /** Opens with the server secret and seals again; `null` for a value that does not open. */
    const reseal = async (
      sealed: { readonly ciphertext: string; readonly nonce: string },
      from: string,
      to: string,
    ) => {
      let plain: Redacted.Redacted<string>
      try {
        plain = await Effect.runPromise(secrets.open(from, sealed))
      } catch {
        return null
      }
      return Effect.runPromise(secrets.seal(to, Redacted.value(plain)))
    }
    /** A short-lived owner connection per change: these are rare, and the app's pool stays as is. */
    const asOwner = async <A>(work: (db: SQL) => Promise<A>): Promise<A> => {
      const db = new SQL(Redacted.value(config.databaseMigratorUrl), { max: 1 })
      try {
        return await work(db)
      } finally {
        await db.close()
      }
    }

    return ComponentSchemas.of({
      migrate: (id, files) =>
        Effect.tryPromise({
          try: () =>
            asOwner((db) =>
              db.begin(async (tx) => {
                await tx.unsafe(BOUNDS)
                await tx`select pg_advisory_xact_lock(hashtext(${lockKey(id)}))`
                return runPending(tx, id, files)
              }),
            ),
          catch: (error) => new ComponentMigrationFailed({ message: message(error) }),
        }),
      untouched: () =>
        Effect.promise(() =>
          asOwner((db) =>
            db.begin(async (tx) => {
              await tx.unsafe(BOUNDS)
              return (await usedBy(tx)) === null
            }),
          ),
        ),
      schemaState: (id) =>
        Effect.promise(() =>
          asOwner((db) =>
            db.begin(async (tx) => {
              await tx.unsafe(BOUNDS)
              await tx`select pg_advisory_xact_lock(hashtext(${lockKey(id)}))`
              const schema = componentSchemaName(id)
              const [made] = await tx<{ exists: boolean }[]>`
                select to_regnamespace(${schema}) is not null as exists`
              if (made?.exists !== true) return "absent" as const
              return (await tableWithRows(tx, schema)) === null ? ("empty" as const) : "used"
            }),
          ),
        ),
      whileSettingUp: (work, { wait }) =>
        Effect.acquireUseRelease(
          Effect.promise(async () => {
            // A session lock on a connection of its own, held across the setup's transactions;
            // a process that dies takes it with its connection.
            const db = new SQL(Redacted.value(config.databaseMigratorUrl), { max: 1 })
            try {
              const [row] = wait
                ? await db<{ held: boolean }[]>`
                    select true as held from pg_advisory_lock(hashtext(${SETUP_LOCK}))`
                : await db<{ held: boolean }[]>`
                    select pg_try_advisory_lock(hashtext(${SETUP_LOCK})) as held`
              return { db, held: row?.held === true }
            } catch (error) {
              await db.close()
              throw error
            }
          }),
          ({ held }) => (held ? Effect.asSome(work) : Effect.succeedNone),
          ({ db }) => Effect.promise(() => db.close()),
        ),
      adopt: (row, adoption) => {
        const id = row.manifest.id
        return Effect.tryPromise({
          try: () =>
            asOwner((db) =>
              db.begin(async (tx): Promise<AdoptOutcome> => {
                await tx.unsafe(BOUNDS)
                // The core migrations' lock: instances starting together adopt once, and only
                // after the migration that moved the feature's tables.
                await tx`select pg_advisory_xact_lock(hashtext('audit:migrations'))`
                await tx`select pg_advisory_xact_lock(hashtext(${lockKey(id)}))`
                const [present] = await tx<{ source: string; last_error: string | null }[]>`
                  select source, last_error from public.components where id = ${id}`
                if (present?.source === "bundled") return { _tag: "Present" as const }
                if (present !== undefined) {
                  // Someone else's package holds the id: it never runs over the feature's data.
                  const reason = `${id} is the id of a built-in feature whose data only its bundled component may take over; uninstall and purge this ${present.source} package (its schema, which holds the feature's data, stays)`
                  if (present.last_error === reason)
                    return { _tag: "Refused", reason, first: false }
                  await tx`
                    update public.components
                    set status = case when status = 'uninstalled' then status else 'disabled' end,
                      last_error = ${reason}
                    where id = ${id}`
                  return { _tag: "Refused", reason, first: true }
                }
                // No schema: a fresh install dropped what the core migration made, or it was
                // purged since it was adopted (its schema went with the moved data). Nothing to
                // take over; the owner installs it from the store when they want it.
                const schema = componentSchemaName(id)
                const [made] = await tx<{ moved: boolean }[]>`
                  select to_regnamespace(${schema}) is not null as moved`
                if (made?.moved !== true) return { _tag: "Absent" as const }
                // A database nobody has set up: what the core migration made goes, unless
                // someone's data may be in it (a restore under way, a setup committing).
                const [workspace] = await tx<{ set_up: boolean }[]>`
                  select exists (select 1 from public.workspace) as set_up`
                if (workspace?.set_up !== true) {
                  const reason = await keptBy(tx, schema)
                  if (reason !== null) return { _tag: "Deferred" as const, reason }
                  await tx.unsafe(`drop schema "${schema}" cascade`)
                  await tx`delete from public.entity_types where component_id = ${id}`
                  await tx`delete from public.notification_kinds where component_id = ${id}`
                  await tx`delete from public.roles where component_id = ${id}`
                  await tx`delete from public.permissions where component_id = ${id}`
                  return { _tag: "Released" as const }
                }
                const enabled =
                  typeof adoption.enabled === "boolean"
                    ? adoption.enabled
                    : (await tx.unsafe<{ enabled: boolean }[]>(adoption.enabled))[0]?.enabled ===
                      true
                await tx`
                  insert into public.components
                    (id, version, name, manifest, package, sha256, size, status, source, adopted_at,
                      adoption_recorded)
                  values (${id}, ${row.manifest.version}, ${row.manifest.name},
                    ${row.manifest}, ${row.bytes}, ${row.sha256}, ${row.bytes.byteLength},
                    ${enabled ? "enabled" : "disabled"}, 'bundled', now(), false)`
                for (const name of adoption.baseline) {
                  const file = adoption.files.find((candidate) => candidate.name === name)
                  if (file === undefined) throw new Error(`${id} has no migration ${name}`)
                  await tx`
                    insert into public.component_migrations (component_id, name, hash)
                    values (${id}, ${file.name}, ${file.hash})`
                }
                if (adoption.move !== undefined) {
                  await adoption.move({
                    query: (statement, params = []) =>
                      tx.unsafe<Array<Record<string, unknown>>>(statement, [...params]),
                    reseal,
                  })
                }
                await runPending(tx, id, adoption.files)
                return { _tag: "Adopted" }
              }),
            ),
          catch: (error) => new ComponentMigrationFailed({ message: message(error) }),
        })
      },
      purge: (id, { keepSchema }) =>
        Effect.promise(() =>
          asOwner((db) =>
            db.begin(async (tx) => {
              await tx.unsafe(BOUNDS)
              await tx`select pg_advisory_xact_lock(hashtext(${lockKey(id)}))`
              if (!keepSchema) {
                await tx.unsafe(`drop schema if exists "${componentSchemaName(id)}" cascade`)
              }
              // Only what it owns: the types and kinds named `<id>:…`, and a built-in feature's bare
              // ones registered under its id when it is the image's own package. Its entities (and
              // what hangs off them: references, grants, comments) and its notifications go before
              // its registry rows, which the foreign keys keep until then.
              const [row] = await tx<{ owns: boolean }[]>`
                select source = 'bundled' as owns from public.components where id = ${id}`
              const owns = row?.owns === true
              const prefix = `${id}:`
              await tx`
                delete from public.entities
                where type in (select type from public.entity_types where component_id = ${id}
                  and (${owns} or starts_with(type, ${prefix})))`
              await tx`
                delete from public.notifications
                where kind in (select kind from public.notification_kinds where component_id = ${id}
                  and (${owns} or starts_with(kind, ${prefix})))`
              await tx`
                delete from public.notification_prefs
                where kind in (select kind from public.notification_kinds where component_id = ${id}
                  and (${owns} or starts_with(kind, ${prefix})))`
              // Its roles (with their assignments) and its permissions (with their place in custom
              // roles) go too: the foreign keys cascade.
              await tx`delete from public.roles where component_id = ${id}`
              await tx`delete from public.permissions where component_id = ${id}`
              await tx`
                delete from public.entity_types
                where component_id = ${id} and (${owns} or starts_with(type, ${prefix}))`
              await tx`
                delete from public.notification_kinds
                where component_id = ${id} and (${owns} or starts_with(kind, ${prefix}))`
              // References to its outside things: their keys start with its id, and nothing could
              // resolve them any more.
              await tx`
                delete from public."references"
                where kind = 'external' and starts_with(target_key, ${`${id}:`})`
              // Its migrations, secrets, settings and delegations go with the row.
              await tx`delete from public.components where id = ${id}`
            }),
          ),
        ),
    })
  }),
)
