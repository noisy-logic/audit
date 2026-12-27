/**
 * Choosing the official components at setup, on a real server and a fresh database: nothing of
 * any is there until someone chooses it; the chosen ones are on together with the workspace, or,
 * when one fails or the workspace cannot be made, neither is; a setup that died part way is taken
 * back at the next start, one running on another server is not; the unauthenticated routes install
 * nothing but the official packages and reveal nothing once the workspace exists.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { join } from "node:path"
import { SQL } from "bun"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { PASSWORD } from "@audit/testkit/fixtures"
import { Option, Redacted } from "effect"
import { type RunningServer, startServer } from "../src/main.ts"
import {
  buildCustom,
  buildProbe,
  client,
  eventually,
  freePort,
  signIn,
  spawnServer,
} from "./component-helpers.ts"

// Real servers, several databases.
setDefaultTimeout(240_000)

const TOKEN = "a-setup-token-only-these-tests-know"
const OWNER = {
  workspaceName: "Kestrel",
  name: "Olivia Owner",
  email: "owner@example.test",
  password: PASSWORD,
}

const databases: Array<TestDatabase> = []
const servers: Array<RunningServer> = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()))
  await Promise.all(databases.splice(0).map((db) => db.drop()))
})

const freshDatabase = async () => {
  const db = await makeTestDatabase()
  databases.push(db)
  return db
}

const start = async (db: TestDatabase, components = true) => {
  const port = freePort()
  const origin = `http://localhost:${port}`
  const running = await startServer(
    {
      ...db.config,
      port,
      url: new URL(origin),
      components,
      setupToken: Option.some(Redacted.make(TOKEN)),
    },
    { gracefulStopMs: 500 },
  )
  servers.push(running)
  await running.componentsStarted
  const setUp = (chosen: ReadonlyArray<string>, token = TOKEN) =>
    fetch(`${origin}/api/setup`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ ...OWNER, token, components: chosen }),
    })
  return { origin, api: client(origin), setUp }
}

/** The component rows, by id. */
const installed = async (
  db: TestDatabase,
): Promise<Array<{ id: string; status: string; source: string }>> => [
  ...(await db.superuser`select id, status, source from public.components order by id`),
]

/** The components' schemas there are. */
const schemas = async (db: TestDatabase) =>
  (
    await db.superuser`
      select nspname from pg_namespace where starts_with(nspname, 'component_') order by nspname`
  ).map((row: { nspname: string }) => row.nspname)

/** Waits until the component rows are as `ready` wants them. */
const until = (
  db: TestDatabase,
  ready: (rows: ReadonlyArray<{ id: string; status: string }>) => boolean,
) => eventually(async () => (ready(await installed(db)) ? true : undefined))

const calendarOn = (rows: ReadonlyArray<{ id: string; status: string }>) =>
  rows.some((row) => row.id === "calendar" && row.status === "enabled")

const workspaces = async (db: TestDatabase) =>
  (await db.superuser`select name from public.workspace`).map((row: { name: string }) => row.name)

type Listed = {
  locale: string
  safeMode: boolean
  components: ReadonlyArray<{
    id: string
    file: string
    name: string
    description: string
    permissions: ReadonlyArray<{ permission: string; title: string; description: string }>
    signIn: boolean
    status: string | null
  }>
}

test("a fresh database keeps none of them; choosing none makes a minimal workspace, and the store turns one on later", async () => {
  const db = await freshDatabase()
  const server = await start(db)
  expect(await installed(db)).toEqual([])
  expect(await schemas(db)).toEqual([])

  // In the browser's language, or the one asked for.
  const offered = await fetch(`${server.origin}/api/setup/components`, {
    headers: { "accept-language": "fr-FR, es;q=0.9, en;q=0.5" },
  })
  expect(offered.status).toBe(200)
  const listed = (await offered.json()) as Listed
  expect(listed.locale).toBe("es")
  expect(listed.safeMode).toBe(false)
  expect(listed.components.map((component) => component.id).toSorted()).toEqual([
    "assistant",
    "calendar",
    "graph",
  ])
  for (const component of listed.components) {
    expect(component).toMatchObject({ signIn: false, status: null })
    expect(component.permissions.length).toBeGreaterThan(0)
  }
  const inPortuguese = (await (
    await fetch(`${server.origin}/api/setup/components?locale=pt-BR`)
  ).json()) as Listed
  expect(inPortuguese.locale).toBe("pt-BR")
  const calendarIn = (list: Listed) =>
    list.components.find((component) => component.id === "calendar")?.permissions[0]?.title
  expect(calendarIn(inPortuguese)).not.toBe(calendarIn(listed))

  expect((await server.setUp([])).status).toBe(204)
  expect(await workspaces(db)).toEqual(["Kestrel"])
  expect(await installed(db)).toEqual([])
  expect(await schemas(db)).toEqual([])

  const cookie = await signIn(server.origin, OWNER.email)
  expect(await (await server.api.get("/api/components", cookie)).json()).toEqual([])
  const store = (await (
    await server.api.get("/api/admin/components/official", cookie)
  ).json()) as Listed
  expect(store.components.map((component) => [component.id, component.status])).toEqual([
    ["assistant", null],
    ["calendar", null],
    ["graph", null],
  ])
  expect((await server.api.installOfficial("calendar", cookie)).status).toBe(200)
  const after = (await (
    await server.api.get("/api/admin/components/official", cookie)
  ).json()) as Listed
  expect(after.components.find((component) => component.id === "calendar")?.status).toBe("enabled")

  // A restart adopts none of the others.
  await servers.pop()?.stop()
  await start(db)
  expect(await installed(db)).toEqual([{ id: "calendar", status: "enabled", source: "bundled" }])
  expect(await schemas(db)).toEqual(["component_calendar"])
})

test("each official component chosen at setup is on with the workspace, alone or all together", async () => {
  const choices = [["calendar"], ["assistant"], ["graph"], ["graph", "calendar", "assistant"]]
  for (const chosen of choices) {
    const db = await freshDatabase()
    const server = await start(db)
    expect((await server.setUp(chosen)).status).toBe(204)
    const sorted = chosen.toSorted()
    expect(await installed(db)).toEqual(
      sorted.map((id) => ({ id, status: "enabled", source: "bundled" })),
    )
    expect(await schemas(db)).toEqual(sorted.map((id) => `component_${id}`))
    const entries = await db.superuser`
      select meta -> 'details' ->> 'componentId' as id from public.trail_events
      where action = 'component.installed' and (meta -> 'details' ->> 'atSetup')::boolean
      order by 1`
    expect(entries.map((row: { id: string }) => row.id)).toEqual(sorted)

    // Running, each with what it tells the interface: the assistant whether there is AI.
    const cookie = await signIn(server.origin, OWNER.email)
    const running = (await (
      await server.api.get("/api/components", cookie)
    ).json()) as ReadonlyArray<{
      id: string
      availability: unknown
    }>
    expect(running.map((component) => component.id).toSorted()).toEqual(sorted)
    for (const component of running) {
      if (component.id === "assistant") {
        expect(component.availability).toMatchObject({ available: false, reason: "off" })
      } else expect(component.availability).toBeNull()
    }
    await servers.pop()?.stop()
    databases.pop()
    await db.drop()
  }
})

test("a component that fails while turned on leaves neither the workspace nor any component", async () => {
  const db = await freshDatabase()
  // An official id, its package broken.
  await buildCustom(
    db.config.componentsDir,
    "mail",
    `export default { activate: async () => { throw new Error("broken on purpose") } }`,
  )
  const server = await start(db)
  const failed = await server.setUp(["calendar", "mail"])
  expect(failed.status).toBe(422)
  const message = ((await failed.json()) as { message: string }).message
  expect(message).toContain("Turning on mail failed, so nothing was set up")
  expect(message).toContain("broken on purpose")
  expect(await workspaces(db)).toEqual([])
  expect(await installed(db)).toEqual([])
  expect(await schemas(db)).toEqual([])
  expect(
    await db.superuser`select action from public.trail_events where starts_with(action, 'component.')`,
  ).toEqual([])

  // The next try starts from nothing.
  expect((await fetch(`${server.origin}/api/setup/components`)).status).toBe(200)
  expect((await server.setUp(["calendar"])).status).toBe(204)
  expect(await installed(db)).toEqual([{ id: "calendar", status: "enabled", source: "bundled" }])
})

test("a workspace that cannot be made takes back every component turned on for it", async () => {
  const db = await freshDatabase()
  await buildCustom(
    db.config.componentsDir,
    "mail",
    `export default { activate: async () => { await new Promise((done) => setTimeout(done, 2000)) } }`,
  )
  const server = await start(db)
  const pending = server.setUp(["calendar", "mail"])
  // Meanwhile the workspace is made another way (another server, the CLI).
  await until(db, (rows) => rows.some((row) => row.id === "mail"))
  await db.superuser`insert into public.workspace (name) values ('Elsewhere')`
  expect((await pending).status).toBe(409)
  expect(await workspaces(db)).toEqual(["Elsewhere"])
  expect(await installed(db)).toEqual([])
  expect(await schemas(db)).toEqual([])
})

test("with COMPONENTS=false none can be chosen, and none works", async () => {
  const db = await freshDatabase()
  const server = await start(db, false)
  const listed = (await (await fetch(`${server.origin}/api/setup/components`)).json()) as Listed
  expect(listed.safeMode).toBe(true)
  const refused = await server.setUp(["calendar"])
  expect(refused.status).toBe(422)
  expect(await refused.text()).toContain("COMPONENTS=false")
  expect(await installed(db)).toEqual([])
  expect((await server.setUp([])).status).toBe(204)
  expect(await installed(db)).toEqual([])
})

test("the setup routes install nothing but official packages, and reveal nothing once set up", async () => {
  const db = await freshDatabase()
  // Someone's own package in the bundled folder: not official.
  await buildProbe(db.config.componentsDir)
  const server = await start(db)
  const listed = (await (await fetch(`${server.origin}/api/setup/components`)).json()) as Listed
  expect(listed.components.map((component) => component.id)).not.toContain("probe")
  const unofficial = await server.setUp(["probe"])
  expect(unofficial.status).toBe(422)
  expect(await unofficial.text()).toContain("not an official component")
  expect((await server.setUp(["calendar"], "a guess")).status).toBe(403)
  expect((await server.setUp(["../calendar"])).status).toBe(400)
  expect((await server.setUp(Array.from({ length: 51 }, () => "calendar"))).status).toBe(400)
  expect(await installed(db)).toEqual([])
  expect(await workspaces(db)).toEqual([])

  expect((await server.setUp([])).status).toBe(204)
  const after = await fetch(`${server.origin}/api/setup/components`)
  expect(after.status).toBe(409)
  const body = await after.text()
  for (const id of ["calendar", "assistant", "graph", "probe"]) expect(body).not.toContain(id)
  expect((await server.setUp(["calendar"])).status).toBe(403)
  expect(await installed(db)).toEqual([])
})

test("a setup running on another server keeps what it turned on", async () => {
  const db = await freshDatabase()
  await buildCustom(
    db.config.componentsDir,
    "mail",
    `export default { activate: async () => { await new Promise((done) => setTimeout(done, 3000)) } }`,
  )
  const first = await start(db)
  const pending = first.setUp(["calendar", "mail"])
  await until(db, calendarOn)
  // Another server starts meanwhile, with no workspace yet.
  await start(db)
  expect((await pending).status).toBe(204)
  expect(await workspaces(db)).toEqual(["Kestrel"])
  expect(await installed(db)).toEqual([
    { id: "calendar", status: "enabled", source: "bundled" },
    { id: "mail", status: "enabled", source: "bundled" },
  ])
  expect(await schemas(db)).toEqual(["component_calendar", "component_mail"])
})

test("a setup whose server died part way is taken back at the next start", async () => {
  const db = await freshDatabase()
  await buildCustom(
    db.config.componentsDir,
    "mail",
    `export default { activate: async () => { await new Promise((done) => setTimeout(done, 20000)) } }`,
  )
  const dying = await spawnServer(db.config, { SETUP_TOKEN: TOKEN })
  try {
    void fetch(`${dying.origin}/api/setup`, {
      method: "POST",
      headers: { origin: dying.origin, "content-type": "application/json" },
      body: JSON.stringify({ ...OWNER, token: TOKEN, components: ["calendar", "mail"] }),
    }).catch(() => undefined)
    await until(db, calendarOn)
  } finally {
    await dying.crash()
  }
  // The next component may have got its schema before the server died.
  expect(await schemas(db)).toContain("component_calendar")

  const server = await start(db)
  expect(await installed(db)).toEqual([])
  expect(await schemas(db)).toEqual([])
  expect((await server.setUp([])).status).toBe(204)
  expect(await installed(db)).toEqual([])
})

test("the entries of the components turned on commit with the workspace, or neither does", async () => {
  const db = await freshDatabase()
  const server = await start(db)
  // The audit log refuses a component's entry: the setup has to fail as a whole.
  await db.superuser.unsafe(`
    create function public.refuse_component_entries() returns trigger language plpgsql as $$
    begin
      if new.action = 'component.installed' then raise exception 'refused on purpose'; end if;
      return new;
    end $$;
    create trigger refuse_component_entries before insert on public.trail_events
      for each row execute function public.refuse_component_entries();`)
  expect((await server.setUp(["calendar"])).status).toBeGreaterThanOrEqual(400)
  expect(await workspaces(db)).toEqual([])
  expect(await installed(db)).toEqual([])
  expect(await schemas(db)).toEqual([])

  await db.superuser.unsafe(`drop trigger refuse_component_entries on public.trail_events`)
  expect((await server.setUp(["calendar"])).status).toBe(204)
  const entries = await db.superuser`
    select action, meta -> 'details' as details from public.trail_events
    where action in ('workspace.created', 'component.installed', 'components.chosen_at_setup')
    order by seq`
  expect(entries.map((row: { action: string }) => row.action)).toEqual([
    "workspace.created",
    "component.installed",
    "components.chosen_at_setup",
  ])
  expect(entries[2].details).toEqual({ components: ["calendar"] })
})

/** `audit create-owner` on the command line, against `db`, while no server needs to run. */
const createOwnerCli = async (db: TestDatabase, email: string) => {
  const cli = Bun.spawn(
    ["bun", join(import.meta.dir, "../src/cli.ts"), "create-owner", "--email", email],
    {
      env: {
        ...Bun.env,
        AUDIT_URL: "http://localhost:1",
        DATABASE_URL: Redacted.value(db.config.databaseUrl),
        AUDIT_SECRET_KEY: Redacted.value(db.config.secretKey),
        DATA_DIR: db.config.dataDir,
        COMPONENTS_DIR: db.config.componentsDir,
        WEB_DIST: db.config.webDist,
        LOG_LEVEL: "error",
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  const [stdout, stderr, code] = await Promise.all([
    new Response(cli.stdout).text(),
    new Response(cli.stderr).text(),
    cli.exited,
  ])
  return { stdout, stderr, code, cli }
}

test("create-owner takes back what a setup that died left, like a server starting", async () => {
  const db = await freshDatabase()
  await buildCustom(
    db.config.componentsDir,
    "mail",
    `export default { activate: async () => { await new Promise((done) => setTimeout(done, 20000)) } }`,
  )
  const dying = await spawnServer(db.config, { SETUP_TOKEN: TOKEN })
  try {
    void fetch(`${dying.origin}/api/setup`, {
      method: "POST",
      headers: { origin: dying.origin, "content-type": "application/json" },
      body: JSON.stringify({ ...OWNER, token: TOKEN, components: ["calendar", "mail"] }),
    }).catch(() => undefined)
    await until(db, calendarOn)
  } finally {
    await dying.crash()
  }
  expect(await schemas(db)).toContain("component_calendar")

  const created = await createOwnerCli(db, "rescue@example.test")
  expect(created.code).toBe(0)
  expect(created.stdout).toContain("rescue@example.test: workspace created.")
  expect(await workspaces(db)).toEqual(["Workspace"])
  expect(await installed(db)).toEqual([])
  expect(await schemas(db)).toEqual([])
})

test("create-owner waits for a setup running elsewhere, then adds the owner to its workspace", async () => {
  const db = await freshDatabase()
  const holder = new SQL(Redacted.value(db.config.databaseUrl), { max: 1 })
  try {
    await holder`select pg_advisory_lock(hashtext('audit:components:setup'))`
    const pending = createOwnerCli(db, "second@example.test")
    // The command waits on the setup's lock, the workspace not made yet.
    await eventually(async () => {
      const [waiting] = await db.superuser`
        select count(*)::int as n from pg_locks
        where locktype = 'advisory' and not granted
          and database = (select oid from pg_database where datname = current_database())`
      return waiting.n > 0 ? true : undefined
    })
    expect(await workspaces(db)).toEqual([])
    // Meanwhile the setup holding the lock makes the workspace, then lets go.
    await db.superuser`insert into public.workspace (name) values ('Kestrel')`
    await holder`select pg_advisory_unlock(hashtext('audit:components:setup'))`
    const created = await pending
    expect(created.code).toBe(0)
    expect(created.stdout).toContain("second@example.test: owner account created.")
    expect(await workspaces(db)).toEqual(["Kestrel"])
  } finally {
    await holder.close()
  }
})
