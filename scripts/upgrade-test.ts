/**
 * `bun run test:upgrade`: upgrade drill, in two parts. Exits 0 when both pass.
 *
 * 1. Previous migration set: migrates a source database with a copy of the migrations minus the
 *    newest one (what a deployed backup looks like before this release), backs it up, restores it
 *    into a fresh database with this build's migrations, and checks that the restore migrated
 *    forward, the audit log verifies, and the server becomes ready. The "previous" set is copied
 *    from packages/db/drizzle at run time, so this part keeps working as migrations are added.
 * 2. Released data: restores the v2.1.0 fixture (`scripts/upgrade-fixture/`, a backup v2.1.0 took
 *    of a workspace holding every kind of data) with this build, starts the server, and checks
 *    with `scripts/upgrade-fixture/assertions.ts` that counts, who sees what, links, backlinks and
 *    doc order are what v2.1.0 answered, the sealed AI key still opens, and the audit log verifies.
 *    The calendar's and the assistant's data are compared row by row with the restored dump
 *    (`calendar.ts`, `assistant.ts`); no provider is asked anything until someone uses the
 *    assistant; digests, upkeep and a workspace that never used AI are moved from raw restores.
 *    v3.0.0's project names (`scripts/upgrade-fixture/names.ts`): every project takes the slug its
 *    name gives (with projects added whose names make one slug or are in other scripts), every
 *    stored link and mention opens the same item by the new name, and task notifications show the
 *    project's current name.
 *    The graph is on and draws every link v2.1.0 kept (`graph.ts`); its first migration makes the
 *    schema the core migration made.
 *
 * See docs/operations/restore-drill.md.
 */
import { SQL } from "bun"
import { cp, readdir, rm } from "node:fs/promises"
import { join } from "node:path"
import {
  appEnv,
  buildBundledComponents,
  createDatabase,
  databaseName,
  databaseUrl,
  dropDatabase,
  freePort,
  removeDir,
  root,
  runCli,
  type RunningServer,
  serveUntilReady,
  startServer,
  step,
  tempDir,
} from "./ops-lib.ts"
import {
  checkSealedKey,
  checkTrail,
  checkVaultRoundTrip,
  compareSnapshots,
  type Expected,
  PASSWORD,
  readCounts,
  readSnapshot,
} from "./upgrade-fixture/assertions.ts"
import { checkGraph } from "./upgrade-fixture/graph.ts"
import {
  checkMovedKeys,
  checkScenario,
  compareAssistantData,
  compareBaseline,
  comparePassages,
  emptyAssistantTables,
  eraseAiUse,
  readAssistantColumns,
  readAssistantData,
  readAssistantState,
  waitForAssistantIdle,
  writeScenario,
} from "./upgrade-fixture/assistant.ts"
import {
  compareCalendarData,
  compareSchemas,
  readCalendarData,
  readReminders,
  readSchema,
} from "./upgrade-fixture/calendar.ts"
import { type AuthFixture, checkAfterRotation, checkCredentials } from "./upgrade-fixture/auth.ts"
import { Session } from "./upgrade-fixture/client.ts"
import { type MockOpenAi, startMockOpenAi } from "./upgrade-fixture/mock-openai.ts"
import {
  addProjects,
  asNamedBySlug,
  checkLinksOpen,
  checkNotificationNames,
  checkSlugs,
  checkStoredNotifications,
  readBeforeUpgrade,
} from "./upgrade-fixture/names.ts"

const bundledDir = join(root, "packages/db/drizzle")
const fixtureDir = join(root, "scripts/upgrade-fixture/v2.1.0")
const source = databaseName("upgrade_src")
const target = databaseName("upgrade_dst")
const released = databaseName("upgrade_fixture")
// The fixture as v2.1.0 left it, never migrated; one migrated fresh; one whose reminder fell due while
// it was down.
const unmigrated = databaseName("upgrade_raw")
const fresh = databaseName("upgrade_fresh")
const lapsed = databaseName("upgrade_lapsed")
// The fixture with digests, an upkeep comment and a digest message written in; and as a workspace
// that never used AI.
const scenario = databaseName("upgrade_digests")
const unused = databaseName("upgrade_no_ai")
// The fixture with projects v2.1.0 allowed whose names make one slug or are in other scripts.
const named = databaseName("upgrade_names")
/** All migrations of a component, in their order. */
const migrationsOf = async (component: string) => {
  const dir = join(root, "components", component, "migrations")
  const files = (await readdir(dir)).filter((file) => file.endsWith(".sql")).toSorted()
  return (await Promise.all(files.map((file) => Bun.file(join(dir, file)).text()))).join("\n")
}

/** Sets up the fresh database's workspace, choosing the official components. */
const FRESH_SETUP_TOKEN = "upgrade-test-fresh-setup-token"

/**
 * `schema` without the rows of the components' own schemas (`component_<id>`): what a fresh database
 * has before anyone chose a component.
 */
const withoutComponents = (schema: Awaited<ReturnType<typeof readSchema>>) =>
  Object.fromEntries(
    Object.entries(schema).map(([kind, rows]) => [
      kind,
      rows.filter(
        (row) =>
          !["table_schema", "schema", "schemaname", "nspname"].some((key) => {
            const name = row[key]
            return typeof name === "string" && name.startsWith("component_")
          }),
      ),
    ]),
  )

/** The fixture's events with reminders: a series queued for 2099, and one reminded before the backup. */
const QUEUED_SERIES = "01a2b297-93c1-77a7-a2f5-200ff3da82c3"
const REMINDED_EVENT = "01a2b297-941c-772f-82f9-7e6a0ab3d3e3"
/**
 * Applies `env`'s migration set (`MIGRATIONS_DIR`) and nothing else: `audit migrate` of this build
 * would also adopt the bundled components' data, which the previous set has not moved yet.
 */
/** A pg_dump archive restored into `url` as it is, without migrating it. */
const restoreDump = async (dump: string, url: string) => {
  const child = Bun.spawn(["pg_restore", "--no-owner", "--exit-on-error", "--dbname", url, dump], {
    stdout: "inherit",
    stderr: "inherit",
  })
  if ((await child.exited) !== 0) throw new Error(`pg_restore of ${dump} failed`)
}

const withSql = async (url: string, work: (sql: SQL) => Promise<void>) => {
  const sql = new SQL(url)
  try {
    await work(sql)
  } finally {
    await sql.close()
  }
}

/**
 * Waits until each event's reminders were sent and queued as `expected`, then a little longer, so
 * one sent twice shows.
 */
const checkReminders = async (
  url: string,
  expected: Readonly<Record<string, { readonly sent: number; readonly queued: number }>>,
) => {
  const read = async () =>
    Object.fromEntries(
      await Promise.all(
        Object.keys(expected).map(async (eventId) => {
          const { sent, queued } = await readReminders(url, eventId)
          return [eventId, { sent: sent.length, queued: queued.length }] as const
        }),
      ),
    )
  const wanted = JSON.stringify(expected)
  const deadline = Date.now() + 30_000
  while (JSON.stringify(await read()) !== wanted && Date.now() < deadline) await Bun.sleep(500)
  await Bun.sleep(5_000)
  const found = await read()
  if (JSON.stringify(found) !== wanted) {
    throw new Error(`reminders: expected ${wanted}, found ${JSON.stringify(found)}`)
  }
}

/** Fails when the mock was asked anything since it counted `before`, or refused anything. */
const checkNoProviderCall = (mock: MockOpenAi, before: number, when: string) => {
  const more = asked(mock) - before + mock.refused()
  if (more > 0) throw new Error(`a provider was asked ${more} time(s) ${when}`)
}

/** Everything asked of the mock so far, a look without a key included. */
const asked = (mock: MockOpenAi) => mock.served() + mock.keyless()

/**
 * Migrates `url` as it is (a raw v2.1.0 restore, changed or not) with this build and starts the
 * server on it, then waits until the first start's reindex is done; the caller stops it.
 */
const upgradeAndStart = async (url: string, env: Record<string, string>, label: string) => {
  const port = freePort()
  const dataDir = await tempDir(label)
  dirs.push(dataDir)
  const upgradeEnv = {
    ...appEnv({ database: url, dataDir, port, componentsDir: env.COMPONENTS_DIR ?? "" }),
    COMPONENT_PRIVATE_HOSTS: env.COMPONENT_PRIVATE_HOSTS ?? "",
  }
  await runCli(["migrate"], upgradeEnv)
  const origin = `http://127.0.0.1:${port}`
  const running = await startServer(upgradeEnv, origin)
  try {
    await waitForAssistantIdle(url)
  } catch (error) {
    await running.stop()
    throw error
  }
  return { running, origin }
}

const migrateOnly = async (env: Record<string, string>) => {
  const script = `
import { Effect, Redacted } from "effect"
import { ensureAppLogin } from "@audit/infrastructure/app-login"
import { migrateDatabase } from "@audit/infrastructure/database"
const url = Redacted.make(process.env.DATABASE_URL)
await Effect.runPromise(migrateDatabase(url))
await Effect.runPromise(ensureAppLogin({ url, migratorUrl: url }))
`
  const child = Bun.spawn(["bun", "-e", script], {
    cwd: join(root, "apps/server"),
    env,
    stdout: "inherit",
    stderr: "inherit",
  })
  if ((await child.exited) !== 0) throw new Error("migrating with the previous set failed")
}

const dirs: string[] = []
let mock: MockOpenAi | undefined
let server: RunningServer | undefined
let failed = false

try {
  const migrations = (await readdir(bundledDir)).toSorted()
  const newest = migrations.at(-1)
  if (newest === undefined || migrations.length < 2) {
    throw new Error("need at least two migrations to build the previous set")
  }
  const previousDir = await tempDir("upgrade-migrations")
  dirs.push(previousDir)
  await cp(bundledDir, previousDir, { recursive: true })
  await rm(join(previousDir, newest), { recursive: true, force: true })
  const previousCount = migrations.length - 1
  console.log(
    `previous migration set: ${previousCount} of ${migrations.length} (without ${newest})`,
  )

  const components = await buildBundledComponents(await tempDir("upgrade-components"))
  dirs.push(components)
  await createDatabase(source)
  await createDatabase(target)
  const sourceData = await tempDir("upgrade-src")
  const targetData = await tempDir("upgrade-dst")
  const backups = await tempDir("upgrade-backups")
  dirs.push(sourceData, targetData, backups)
  const port = freePort()
  const previousEnv = appEnv({
    database: databaseUrl(source),
    dataDir: sourceData,
    backupDir: backups,
    migrationsDir: previousDir,
    port,
    componentsDir: components,
  })
  const currentEnv = appEnv({
    database: databaseUrl(target),
    dataDir: targetData,
    backupDir: backups,
    port,
    componentsDir: components,
  })

  step("migrate the source with the previous migration set")
  await migrateOnly(previousEnv)

  step("back up the previous-version database")
  const backupOutput = await runCli(["backup"], previousEnv)
  const dir = backupOutput.match(/^Backup written to (.+?) \(/m)?.[1]
  if (dir === undefined) throw new Error("backup output did not name the backup directory")

  step("restore into a fresh database with this build's migrations")
  const restoreOutput = await runCli(["restore", dir], currentEnv)
  if (!restoreOutput.includes(`backup had ${previousCount} migrations`)) {
    throw new Error(`restore did not report ${previousCount} migrations in the backup`)
  }

  step("verify the audit log on the upgraded database")
  await runCli(["trail", "verify"], currentEnv)

  step("start the server on the upgraded database")
  await serveUntilReady(currentEnv, `http://127.0.0.1:${port}`)

  step("restore the v2.1.0 fixture with this build")
  // Waits here while another checkout's run holds the mock's port.
  mock = await startMockOpenAi()
  const answered = (await Bun.file(join(fixtureDir, "expected.json")).json()) as Expected
  // The passages are compared one by one instead (`comparePassages`): one whose text the first
  // start's rebuild changed waits for its vector, so v2.1.0's count of items with one no longer holds.
  const expected: Expected = {
    ...answered,
    counts: Object.fromEntries(
      Object.entries(answered.counts).filter(([kind]) => kind !== "embedded_entities"),
    ),
  }
  await createDatabase(released)
  const releasedUrl = databaseUrl(released)
  const releasedData = await tempDir("upgrade-fixture")
  dirs.push(releasedData)
  const releasedPort = freePort()
  const origin = `http://127.0.0.1:${releasedPort}`
  const releasedEnv: Record<string, string> = {
    ...appEnv({
      database: releasedUrl,
      dataDir: releasedData,
      port: releasedPort,
      componentsDir: components,
    }),
    // The fixture's provider is the mock on loopback, which the assistant may reach only so.
    COMPONENT_PRIVATE_HOSTS: `assistant=${new URL(mock.baseUrl).host}`,
    AUTH_SIGNIN_PER_IP_PER_MINUTE: "1000",
    // The credential checks act as several browsers, each from its own forwarded address.
    TRUST_PROXY: "true",
  }
  await runCli(["restore", fixtureDir], releasedEnv)
  await runCli(["trail", "verify"], releasedEnv)
  await createDatabase(unmigrated)
  await restoreDump(join(fixtureDir, "database.dump"), databaseUrl(unmigrated))

  step("the assistant's data moved into its component unchanged")
  const assistantColumns = await readAssistantColumns(databaseUrl(unmigrated))
  const v210Assistant = await readAssistantData(databaseUrl(unmigrated), "v2.1.0", assistantColumns)
  const unproven = emptyAssistantTables(v210Assistant)
  if (unproven.length > 0) throw new Error(unproven.join("\n  "))
  const restored = compareAssistantData(
    v210Assistant,
    await readAssistantData(releasedUrl, "component", assistantColumns),
  )
  if (restored.length > 0) {
    throw new Error(`the assistant's data changed:\n  ${restored.join("\n  ")}`)
  }

  // v2.1.0's data before it migrates, with projects whose names make one slug or are in other
  // scripts: the keys v3.0.0 renames from, and the names it makes slugs of.
  await createDatabase(named)
  await restoreDump(join(fixtureDir, "database.dump"), databaseUrl(named))
  await addProjects(databaseUrl(named))
  const before = await readBeforeUpgrade(databaseUrl(named))

  step("compare with what v2.1.0 answered")
  server = await startServer(releasedEnv, origin)
  await waitForAssistantIdle(releasedUrl)

  step("the first start asked no provider; keys are the component's; passages follow the reindex")
  checkNoProviderCall(mock, 0, "through restore, migration and first start")
  await checkMovedKeys(databaseUrl(unmigrated), releasedUrl)
  const started = await readAssistantData(releasedUrl, "component", assistantColumns)
  const afterStart = [
    ...compareAssistantData(v210Assistant, started, { skip: ["embeddings"] }),
    ...comparePassages(v210Assistant.embeddings ?? [], started.embeddings ?? []),
  ]
  if (afterStart.length > 0) {
    throw new Error(`the first start changed the assistant's data:\n  ${afterStart.join("\n  ")}`)
  }
  const cutoff = new Date(expected.cutoff)
  // Counted before anyone signs in: sign-ins write sessions and audit entries.
  const counts = await readCounts(releasedUrl, cutoff)
  const actual = await readSnapshot({
    origin,
    databaseUrl: releasedUrl,
    people: expected.people,
    items: expected.items,
    cutoff,
    counts,
  })
  const problems = compareSnapshots(await asNamedBySlug(expected, before, releasedUrl), actual)
  if (problems.length > 0) {
    throw new Error(`the upgrade changed v2.1.0's data:\n  ${problems.join("\n  ")}`)
  }
  const ownerEmail = expected.people.find((person) => person.role === "owner")?.email
  if (ownerEmail === undefined) throw new Error("the fixture has no owner")
  const owner = new Session(origin, ownerEmail)
  if ((await owner.signIn(PASSWORD)) !== 200) throw new Error("the owner cannot sign in")
  await checkSealedKey(owner, expected.providerId, mock)
  await checkVaultRoundTrip(owner, releasedUrl)
  await checkTrail(owner)

  step("links, mentions and notifications name projects by their slugs")
  const people: Array<Session> = []
  for (const person of expected.people.filter((candidate) => candidate.active)) {
    const session = new Session(origin, person.email)
    if ((await session.signIn(PASSWORD)) !== 200) throw new Error(`${person.email} cannot sign in`)
    people.push(session)
  }
  console.log(
    `${await checkLinksOpen(owner, releasedUrl)} link and mention targets open the same item`,
  )
  console.log(
    `${await checkNotificationNames(people, owner, releasedUrl)} task notifications by name`,
  )

  step("every project takes the slug its name gives, in any script, the oldest first")
  const namedData = await tempDir("upgrade-names")
  dirs.push(namedData)
  await runCli(
    ["migrate"],
    appEnv({
      database: databaseUrl(named),
      dataDir: namedData,
      port: freePort(),
      componentsDir: components,
    }),
  )
  console.log(`${await checkSlugs(before, databaseUrl(named))} projects have their slugs`)
  console.log(
    `${await checkStoredNotifications(before, databaseUrl(named))} notifications hold project and number`,
  )
  step("the graph is on where v2.1.0 had a workspace, and draws the links it kept")
  const graphProblems = await checkGraph(owner, expected.links)
  if (graphProblems.length > 0) throw new Error(`the graph:\n  ${graphProblems.join("\n  ")}`)

  step("the calendar's data moved into its component unchanged")
  const moved = compareCalendarData(
    await readCalendarData(databaseUrl(unmigrated), "v2.1.0"),
    await readCalendarData(releasedUrl, "component"),
  )
  if (moved.length > 0) throw new Error(`the calendar's data changed:\n  ${moved.join("\n  ")}`)

  step("a fresh database has the upgraded one's core schema, and nothing of a component")
  await createDatabase(fresh)
  const freshData = await tempDir("upgrade-fresh")
  dirs.push(freshData)
  const freshPort = freePort()
  const freshEnv = {
    ...appEnv({
      database: databaseUrl(fresh),
      dataDir: freshData,
      port: freshPort,
      componentsDir: components,
    }),
    SETUP_TOKEN: FRESH_SETUP_TOKEN,
  }
  await runCli(["migrate"], freshEnv)
  const upgradedSchema = await readSchema(releasedUrl)
  const core = compareSchemas(
    await readSchema(databaseUrl(fresh)),
    withoutComponents(upgradedSchema),
  )
  if (core.length > 0) throw new Error(`the core schemas differ:\n  ${core.join("\n  ")}`)

  step("a fresh workspace that chose the official components has the upgraded one's schema")
  const freshOrigin = `http://127.0.0.1:${freshPort}`
  const freshServer = await startServer(freshEnv, freshOrigin)
  try {
    const setUp = await fetch(`${freshOrigin}/api/setup`, {
      method: "POST",
      headers: { origin: freshOrigin, "content-type": "application/json" },
      body: JSON.stringify({
        token: FRESH_SETUP_TOKEN,
        workspaceName: "Fresh",
        name: "Fresh Owner",
        email: "fresh.owner@example.test",
        password: PASSWORD,
        components: ["calendar", "assistant", "graph"],
      }),
    })
    if (setUp.status !== 204) {
      throw new Error(`the setup answered ${setUp.status}: ${await setUp.text()}`)
    }
  } finally {
    await freshServer.stop()
  }
  const schema = compareSchemas(await readSchema(databaseUrl(fresh)), upgradedSchema)
  if (schema.length > 0) throw new Error(`the schemas differ:\n  ${schema.join("\n  ")}`)

  step("the assistant's migrations make the schema its move left")
  const baseline = await compareBaseline(
    releasedUrl,
    "component_assistant",
    await migrationsOf("assistant"),
  )
  if (baseline.length > 0) {
    throw new Error(
      `the assistant's migrations differ from the moved tables:\n  ${baseline.join("\n  ")}`,
    )
  }

  step("the graph's migrations make the schema the core migration made")
  const graphBaseline = await compareBaseline(
    releasedUrl,
    "component_graph",
    await migrationsOf("graph"),
  )
  if (graphBaseline.length > 0) {
    throw new Error(
      `the graph's migrations differ from the core migration:\n  ${graphBaseline.join("\n  ")}`,
    )
  }

  step("digests move with their channel and a delegation; one without a channel stops and says so")
  await createDatabase(scenario)
  await restoreDump(join(fixtureDir, "database.dump"), databaseUrl(scenario))
  const written = await writeScenario(databaseUrl(scenario))
  const askedBefore = asked(mock)
  const digests = await upgradeAndStart(databaseUrl(scenario), releasedEnv, "upgrade-digests")
  try {
    checkNoProviderCall(mock, askedBefore, "while the digests' workspace upgraded and started")
    const scenarioProblems = await checkScenario(databaseUrl(scenario), written)
    if (scenarioProblems.length > 0) {
      throw new Error(`digests and upkeep:\n  ${scenarioProblems.join("\n  ")}`)
    }
  } finally {
    await digests.running.stop()
  }

  step("a workspace that never used AI keeps the assistant off and loses nothing")
  await createDatabase(unused)
  await restoreDump(join(fixtureDir, "database.dump"), databaseUrl(unused))
  await eraseAiUse(databaseUrl(unused))
  const unusedBefore = await readAssistantData(databaseUrl(unused), "v2.1.0", assistantColumns)
  const noAi = await upgradeAndStart(databaseUrl(unused), releasedEnv, "upgrade-no-ai")
  try {
    checkNoProviderCall(mock, askedBefore, "while a workspace without AI upgraded and started")
    const state = await readAssistantState(databaseUrl(unused))
    if (state.status !== "disabled" || state.keys !== 0) {
      throw new Error(`the assistant of a workspace without AI: ${JSON.stringify(state)}`)
    }
    const unusedOwner = new Session(noAi.origin, ownerEmail)
    if ((await unusedOwner.signIn(PASSWORD)) !== 200) throw new Error("the owner cannot sign in")
    const availability = await unusedOwner.send("GET", "/api/components/assistant/availability")
    if (availability.status !== 404) {
      throw new Error(`the disabled assistant answered ${availability.status}`)
    }
    const lost = compareAssistantData(
      unusedBefore,
      await readAssistantData(databaseUrl(unused), "component", assistantColumns),
    )
    if (lost.length > 0) throw new Error(`a workspace without AI changed:\n  ${lost.join("\n  ")}`)
  } finally {
    await noAi.running.stop()
  }

  step("reminders sent before the upgrade are not sent again; those queued stay queued once")
  await checkReminders(releasedUrl, {
    [REMINDED_EVENT]: { sent: 1, queued: 0 },
    [QUEUED_SERIES]: { sent: 0, queued: 2 },
  })

  // The reminded event moved to have started five minutes ago, with its reminder still queued as
  // v2.1.0 had it a minute before: the server was down from then until after the upgrade. Once the
  // event is over, nobody would be reminded (the component's tests show that).
  step("a reminder that fell due while the server was down arrives once")
  await createDatabase(lapsed)
  await restoreDump(join(fixtureDir, "database.dump"), databaseUrl(lapsed))
  await withSql(databaseUrl(lapsed), async (sql) => {
    const startsAt = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 5 * 60_000)
    const endsAt = new Date(startsAt.getTime() + 60 * 60_000)
    await sql`delete from notifications where kind = 'event_reminder'`
    await sql`update events set starts_at = ${startsAt}, ends_at = ${endsAt} where id = ${REMINDED_EVENT}`
    await sql`update pgboss.job set state = 'created', completed_on = null,
        start_after = ${new Date(startsAt.getTime() - 60_000)},
        singleton_key = ${`${REMINDED_EVENT}:1:${startsAt.getTime()}`},
        data = jsonb_set(data, '{startsAt}', to_jsonb(${startsAt.toISOString()}::text))
      where name = 'calendar.reminder' and data ->> 'eventId' = ${REMINDED_EVENT}`
  })
  const lapsedPort = freePort()
  const lapsedData = await tempDir("upgrade-lapsed")
  dirs.push(lapsedData)
  const lapsedEnv = appEnv({
    database: databaseUrl(lapsed),
    dataDir: lapsedData,
    port: lapsedPort,
    componentsDir: components,
  })
  await runCli(["migrate"], lapsedEnv)
  const lapsedServer = await startServer(lapsedEnv, `http://127.0.0.1:${lapsedPort}`)
  try {
    await checkReminders(databaseUrl(lapsed), { [REMINDED_EVENT]: { sent: 1, queued: 0 } })
  } finally {
    await lapsedServer.stop()
  }

  step("sign in with the credentials v2.1.0 issued")
  const credentials = (await Bun.file(join(fixtureDir, "auth.json")).json()) as AuthFixture
  const signIns = await checkCredentials(origin, credentials)
  await server.stop()
  server = undefined

  step("rotate AUDIT_SECRET_KEY, then sign in again")
  const previousKey = releasedEnv.AUDIT_SECRET_KEY
  if (previousKey === undefined) throw new Error("the restore ran without AUDIT_SECRET_KEY")
  const rotatedEnv = {
    ...releasedEnv,
    AUDIT_SECRET_KEY: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"),
    AUDIT_PREVIOUS_SECRET_KEY: previousKey,
  }
  await runCli(["rotate-secret"], rotatedEnv)
  server = await startServer(rotatedEnv, origin)
  const rotated = await checkAfterRotation(origin, credentials, signIns.totpSecret)
  const rotatedOwner = new Session(origin, ownerEmail)
  if ((await rotatedOwner.signIn(PASSWORD)) !== 200) throw new Error("the owner cannot sign in")
  await checkSealedKey(rotatedOwner, expected.providerId, mock)
  await checkTrail(rotatedOwner)
  const failures = [...signIns.failures, ...rotated]
  if (failures.length > 0) {
    throw new Error(`v2.1.0's sign-in credentials:\n  ${failures.join("\n  ")}`)
  }
  console.log("Upgrade test passed.")
} catch (error) {
  failed = true
  console.error(`Upgrade test FAILED: ${error instanceof Error ? error.message : String(error)}`)
} finally {
  await server?.stop()
  await mock?.stop()
  await dropDatabase(source)
  await dropDatabase(target)
  await dropDatabase(released)
  await dropDatabase(unmigrated)
  await dropDatabase(fresh)
  await dropDatabase(lapsed)
  await dropDatabase(scenario)
  await dropDatabase(unused)
  await dropDatabase(named)
  for (const dir of dirs) await removeDir(dir)
}

process.exit(failed ? 1 : 0)
