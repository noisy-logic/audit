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
 *
 * See docs/operations/restore-drill.md.
 */
import { cp, readdir, rm } from "node:fs/promises"
import { join } from "node:path"
import {
  appEnv,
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
import { type AuthFixture, checkAfterRotation, checkCredentials } from "./upgrade-fixture/auth.ts"
import { Session } from "./upgrade-fixture/client.ts"
import { type MockOpenAi, startMockOpenAi } from "./upgrade-fixture/mock-openai.ts"

const bundledDir = join(root, "packages/db/drizzle")
const fixtureDir = join(root, "scripts/upgrade-fixture/v2.1.0")
const source = databaseName("upgrade_src")
const target = databaseName("upgrade_dst")
const released = databaseName("upgrade_fixture")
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
  })
  const currentEnv = appEnv({
    database: databaseUrl(target),
    dataDir: targetData,
    backupDir: backups,
    port,
  })

  step("migrate the source with the previous migration set")
  await runCli(["migrate"], previousEnv)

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
  const expected = (await Bun.file(join(fixtureDir, "expected.json")).json()) as Expected
  await createDatabase(released)
  const releasedUrl = databaseUrl(released)
  const releasedData = await tempDir("upgrade-fixture")
  dirs.push(releasedData)
  const releasedPort = freePort()
  const origin = `http://127.0.0.1:${releasedPort}`
  const releasedEnv: Record<string, string> = {
    ...appEnv({ database: releasedUrl, dataDir: releasedData, port: releasedPort }),
    AI_ALLOW_PRIVATE_BASE_URL: "true",
    AUTH_SIGNIN_PER_IP_PER_MINUTE: "1000",
    // The credential checks act as several browsers, each from its own forwarded address.
    TRUST_PROXY: "true",
  }
  await runCli(["restore", fixtureDir], releasedEnv)
  await runCli(["trail", "verify"], releasedEnv)

  step("compare with what v2.1.0 answered")
  server = await startServer(releasedEnv, origin)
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
  const problems = compareSnapshots(expected, actual)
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
  for (const dir of dirs) await removeDir(dir)
}

process.exit(failed ? 1 : 0)
