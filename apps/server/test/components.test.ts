/**
 * Components through the real server: the owner installs the probe fixture from the bundled
 * folder, and the probe's routes exercise every host API (its schema and transactions, secrets,
 * jobs and schedules, events, notifications, realtime, search, the trail, members and the network
 * check). Then the lifecycle: updates with and without a good migration, components that fail to
 * load, disabling, uninstalling and purging.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import * as identity from "@audit/application/identity/commands"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { brotliDecompressSync } from "node:zlib"
import { PgBoss } from "pg-boss"
import { Redacted } from "effect"
import { type RunningServer, startServer } from "../src/main.ts"
import {
  buildProbe,
  client,
  eventually,
  freePort,
  proofHeader,
  signIn,
  throwingServer,
} from "./component-helpers.ts"

let db: TestDatabase
let running: RunningServer
let origin: string
let api: ReturnType<typeof client>
let owner: Person
let member: Person
let admin: Person
let ownerCookie: string
let adminCookie: string
let memberCookie: string
let bundled: string
let probeV1: string
/** The probe package's hash, which names its web files. */
let probeSha: string

const ROUTE_MS = 1_500

beforeAll(async () => {
  db = await makeTestDatabase()
  bundled = db.config.componentsDir
  await mkdir(bundled, { recursive: true })
  probeV1 = await buildProbe(bundled)
  probeSha = new Bun.CryptoHasher("sha256")
    .update(await Bun.file(join(bundled, probeV1)).bytes())
    .digest("hex")
  const port = freePort()
  origin = `http://localhost:${port}`
  api = client(origin)
  running = await startServer(
    { ...db.config, port, url: new URL(origin) },
    { gracefulStopMs: 500, componentLimits: { routeMs: ROUTE_MS, searchMs: 500 } },
  )
  owner = await setupWorkspace(db)
  member = await addPerson(db, owner, "Mia", "member")
  admin = await addPerson(db, owner, "Ada", "admin")
  ownerCookie = await signIn(origin, owner.email)
  adminCookie = await signIn(origin, admin.email)
  memberCookie = await signIn(origin, member.email)
}, 120_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
})

const json = async <A = Record<string, unknown>>(response: Response): Promise<A> =>
  (await response.json()) as A

/** Installs with a fresh proof, or with `proof` when given (an empty one sends none). */
const install = async (file: string, proof?: Record<string, string>) =>
  api.post(
    "/api/admin/components/install",
    ownerCookie,
    { file, ...(await api.consentFor(file, ownerCookie)) },
    proof ?? (await proofHeader(origin, ownerCookie)),
  )

interface Installed {
  readonly id: string
  readonly version: string
  readonly status: string
  readonly active: boolean
  readonly lastError: string | null
}

const installedOf = async (id: string) => {
  const list = await json<{ installed: ReadonlyArray<Installed> }>(
    await api.get("/api/admin/components", ownerCookie),
  )
  return list.installed.find((component) => component.id === id)
}

const probeSql = async <A = unknown>(query: string): Promise<Array<A>> => [
  ...(await db.superuser.unsafe<A[]>(query)),
]

/** Subscribes `cookie` to its inbox over `/rpc` and collects the events it receives. */
const subscribe = async (cookie: string) => {
  const socket = new WebSocket(`${origin.replace("http", "ws")}/rpc`, {
    headers: { cookie, origin },
  } as Bun.WebSocketOptions)
  const hello = Promise.withResolvers<void>()
  const events: Array<Record<string, unknown>> = []
  socket.addEventListener("open", () =>
    socket.send(
      JSON.stringify({
        _tag: "Request",
        id: "1",
        tag: "realtime.subscribe",
        payload: { scopes: ["inbox"] },
        headers: [],
      }),
    ),
  )
  socket.addEventListener("message", (message) => {
    const data = JSON.parse(String(message.data)) as {
      _tag: string
      values?: ReadonlyArray<{ _tag: string; event?: Record<string, unknown> }>
    }
    if (data._tag !== "Chunk") return
    for (const value of data.values ?? []) {
      if (value._tag === "Hello") hello.resolve()
      if (value._tag === "Event" && value.event !== undefined) events.push(value.event)
    }
    socket.send(JSON.stringify({ _tag: "Ack", requestId: "1" }))
  })
  await hello.promise
  return { events, close: () => socket.close() }
}

/** Sends a job to the components queue as another server would, bypassing the component. */
const sendJob = async (text: string) => {
  const boss = new PgBoss({
    connectionString: Redacted.value(db.config.databaseUrl),
    schema: "pgboss",
    supervise: false,
    schedule: false,
  })
  await boss.start()
  try {
    await boss.send("component.job", { component: "probe", job: "record", data: { text } })
  } finally {
    await boss.stop({ graceful: false, close: true })
  }
}

const jobRuns = async () =>
  (await probeSql<{ text: string }>("select text from component_probe.job_runs")).map(
    (run) => run.text,
  )

describe("managing components", () => {
  test("only the owner may list or install components", async () => {
    for (const cookie of [adminCookie, memberCookie]) {
      expect((await api.get("/api/admin/components", cookie)).status).toBe(403)
      const refused = await api.install(probeV1, cookie)
      expect(refused.status).toBe(403)
    }
    expect(await installedOf("probe")).toBeUndefined()
  })

  test("installing needs a fresh proof, for this action", async () => {
    const missing = await install(probeV1, {})
    expect(missing.status).toBe(403)
    expect((await json(missing)).message).toContain("Confirm it is you first")
    const otherAction = await install(
      probeV1,
      await proofHeader(origin, ownerCookie, "roles.manage"),
    )
    expect(otherAction.status).toBe(403)
    expect(await installedOf("probe")).toBeUndefined()
  })

  test("uploads are refused unless the server allows them", async () => {
    const form = new FormData()
    form.set("file", new File([await Bun.file(join(bundled, probeV1)).bytes()], probeV1))
    const response = await fetch(`${origin}/api/admin/components/upload`, {
      method: "POST",
      headers: { cookie: ownerCookie, origin, ...(await proofHeader(origin, ownerCookie)) },
      body: form,
    })
    expect(response.status).toBe(403)
    expect((await json(response)).message).toContain("COMPONENT_UPLOADS=true")
  })

  test("the owner installs a bundled component, which starts at once", async () => {
    const list = await json<{ available: ReadonlyArray<{ file: string; id: string | null }> }>(
      await api.get("/api/admin/components", ownerCookie),
    )
    expect(list.available).toContainEqual(expect.objectContaining({ file: probeV1, id: "probe" }))
    const response = await install(probeV1)
    expect(response.status).toBe(200)
    expect(await json(response)).toMatchObject({
      id: "probe",
      version: "1.0.0",
      status: "enabled",
      active: true,
      lastError: null,
      source: "bundled",
    })
    const again = await install(probeV1)
    expect(again.status).toBe(409)
  })

  test("members learn the enabled components and their files, nothing private", async () => {
    const enabled = await json<ReadonlyArray<Record<string, unknown>>>(
      await api.get("/api/components", memberCookie),
    )
    expect(enabled).toEqual([
      {
        id: "probe",
        version: "1.0.0",
        name: "Probe",
        contributes: expect.objectContaining({ search: { title: "Probe notes" } }),
        permissionsPolicy: ["microphone"],
        web: `/components/probe/${probeSha}/web.js`,
        style: `/components/probe/${probeSha}/style.css`,
        availability: null,
      },
    ])
    expect((await api.get("/api/components", null)).status).toBe(401)
  })

  test("the web and style files are served to members only, immutable and typed", async () => {
    const web = await api.get(`/components/probe/${probeSha}/web.js`, memberCookie)
    expect(web.status).toBe(200)
    expect(web.headers.get("content-type")).toBe("text/javascript; charset=utf-8")
    expect(web.headers.get("x-content-type-options")).toBe("nosniff")
    expect(web.headers.get("cache-control")).toBe("private, max-age=31536000, immutable")
    const code = await web.text()
    expect(code).toContain("probe")
    // Compressed once and kept; the plain file for a client that does not ask.
    const encoded = await fetch(`${origin}/components/probe/${probeSha}/web.js`, {
      headers: { cookie: memberCookie, "accept-encoding": "br" },
      decompress: false,
    })
    expect(encoded.headers.get("content-encoding")).toBe("br")
    expect(encoded.headers.get("vary")).toBe("Accept-Encoding")
    expect(brotliDecompressSync(await encoded.bytes()).toString()).toBe(code)
    // Its page loaded on demand is a chunk beside it, served the same way.
    const chunk = /\.\/(chunks\/[\w.-]+\.js)/.exec(code)?.[1]
    expect(chunk).toBeDefined()
    const served = await api.get(`/components/probe/${probeSha}/${chunk}`, memberCookie)
    expect(served.status).toBe(200)
    expect(served.headers.get("cache-control")).toBe("private, max-age=31536000, immutable")
    expect(
      (await api.get(`/components/probe/${probeSha}/chunks/nothing.js`, memberCookie)).status,
    ).toBe(404)
    const style = await api.get(`/components/probe/${probeSha}/style.css`, memberCookie)
    expect(style.headers.get("content-type")).toBe("text/css; charset=utf-8")
    // Only what the manifest names, of the running package, for signed-in people.
    expect((await api.get(`/components/probe/${probeSha}/server.js`, memberCookie)).status).toBe(
      404,
    )
    expect(
      (await api.get(`/components/probe/${probeSha}/audit-component.json`, memberCookie)).status,
    ).toBe(404)
    expect((await api.get("/components/probe/1.0.0/web.js", memberCookie)).status).toBe(404)
    expect((await api.get(`/components/probe/${probeSha}/web.js`, null)).status).toBe(401)
  })

  test("the security headers take the running component's additions, never script-src", async () => {
    const response = await api.get("/healthz", null)
    const csp = response.headers.get("content-security-policy") ?? ""
    expect(csp).toContain("connect-src 'self' https://api.probe.example")
    expect(csp).toContain("img-src 'self' data: blob: https://*.probe-cdn.example")
    expect(csp).toContain("script-src 'self';")
    expect(response.headers.get("permissions-policy")).toBe(
      "camera=(), microphone=(self), geolocation=(), payment=()",
    )
  })
})

describe("the host API", () => {
  test("routes need a session and know the member calling", async () => {
    expect((await api.get("/api/components/probe/me", null)).status).toBe(401)
    const me = await json(await api.get("/api/components/probe/me", memberCookie))
    expect(me).toEqual({
      id: member.userId,
      name: "Mia",
      email: member.email,
      role: "member",
      locale: "en",
    })
    expect((await api.get("/api/components/probe/nothing-here", memberCookie)).status).toBe(404)
    expect((await api.get("/api/components/missing/me", memberCookie)).status).toBe(404)
    // A cross-site write is refused before the component sees it.
    const crossSite = await fetch(`${origin}/api/components/probe/notes`, {
      method: "POST",
      headers: {
        cookie: memberCookie,
        origin: "https://evil.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({ text: "csrf" }),
    })
    expect(crossSite.status).toBe(403)
    expect(await json(await api.get("/api/components/probe/info", memberCookie))).toEqual({
      id: "probe",
      version: "1.0.0",
      url: origin,
    })
  })

  test("its own schema comes first on the search path, as the app role", async () => {
    const created = await api.post("/api/components/probe/notes", memberCookie, {
      text: "first note",
    })
    expect(created.status).toBe(201)
    const notes = await json<ReadonlyArray<{ body: string }>>(
      await api.get("/api/components/probe/notes", memberCookie),
    )
    expect(notes.map((note) => note.body)).toEqual(["first note"])
    const [path] = await json<ReadonlyArray<{ path: string; role: string }>>(
      await api.get("/api/components/probe/search-path", memberCookie),
    )
    expect(path).toEqual({ path: '"component_probe", public', role: "audit_app" })
    const [stored] = await probeSql<{ body: string }>("select body from component_probe.notes")
    expect(stored?.body).toBe("first note")
  })

  test("the search path never reaches the app's pooled connections", async () => {
    // The probe has its own `notifications` table: an app query seeing it would fail or be empty.
    await api.post("/api/components/probe/notify", memberCookie)
    for (let round = 0; round < 5; round++) {
      const responses = await Promise.all([
        ...Array.from({ length: 12 }, () =>
          api.get("/api/components/probe/search-path", memberCookie),
        ),
        ...Array.from({ length: 12 }, () => api.get("/api/notifications", memberCookie)),
      ])
      for (const response of responses) expect(response.status).toBe(200)
      for (const response of responses.slice(12)) {
        const inbox = await json<ReadonlyArray<{ kind: string }>>(response)
        expect(inbox.some((notification) => notification.kind === "component")).toBe(true)
      }
    }
  })

  test("a transaction that rejects is rolled back", async () => {
    const response = await api.post("/api/components/probe/notes/rollback", memberCookie)
    expect(await json(response)).toEqual({ error: "undo" })
    const notes = await probeSql<{ body: string }>("select body from component_probe.notes")
    expect(notes.map((note) => note.body)).not.toContain("rolled back")
  })

  test("secrets are sealed at rest and readable only through the host", async () => {
    expect(
      (await api.put("/api/components/probe/secrets/token", memberCookie, "s3cret-value")).status,
    ).toBe(204)
    expect(await json(await api.get("/api/components/probe/secrets/token", memberCookie))).toEqual({
      value: "s3cret-value",
    })
    const [row] = await probeSql<{ ciphertext: string }>(
      "select ciphertext from component_secrets where component_id = 'probe' and name = 'token'",
    )
    expect(row?.ciphertext).toBeDefined()
    expect(row?.ciphertext).not.toContain("s3cret")
    await api.delete("/api/components/probe/secrets/token", memberCookie)
    expect(await json(await api.get("/api/components/probe/secrets/token", memberCookie))).toEqual({
      value: null,
    })
  })

  test("hooks take calls without a session or origin, and check the caller themselves", async () => {
    await api.put("/api/components/probe/secrets/hook-token", memberCookie, "hook-secret")
    const call = (token: string, extra: Record<string, string> = {}) =>
      fetch(`${origin}/hooks/probe/incoming`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-probe-token": token, ...extra },
        body: JSON.stringify({ text: "pinged" }),
      })
    expect((await call("wrong")).status).toBe(401)
    expect((await call("hook-secret", { origin: "https://payments.example" })).status).toBe(204)
    const runs = await probeSql<{ text: string }>("select text from component_probe.job_runs")
    expect(runs.map((run) => run.text)).toContain("hook:pinged")
    expect((await fetch(`${origin}/hooks/probe/unknown`, { method: "POST" })).status).toBe(404)
  })

  test("jobs run through the shared queue, and schedules are per component and job", async () => {
    expect(
      (await api.post("/api/components/probe/jobs", memberCookie, { text: "from a job" })).status,
    ).toBe(202)
    await eventually(async () => {
      const runs = await probeSql<{ text: string }>("select text from component_probe.job_runs")
      return runs.some((run) => run.text === "from a job") ? true : undefined
    })
    const schedules = await probeSql<{ key: string; data: unknown }>(
      "select key, data from pgboss.schedule where name = 'component.job'",
    )
    expect(schedules).toEqual([
      {
        key: "probe/tick",
        data: { component: "probe", job: "tick", data: { from: "cron" }, scheduled: true },
      },
    ])
  })

  test("events reach the component's handlers after the change commits", async () => {
    const response = await api.patch("/api/me/profile", memberCookie, { title: "Tester" })
    expect(response.status).toBe(200)
    const seen = await eventually(async () => {
      const rows = await probeSql<{ type: string; entity_id: string }>(
        "select type, entity_id from component_probe.seen_events",
      )
      return rows.length > 0 ? rows : undefined
    })
    expect(seen).toContainEqual({ type: "ProfileUpdated", entity_id: member.userId })
  })

  test("a notification without an entity reaches the inbox and folds", async () => {
    await api.post("/api/components/probe/notify", memberCookie)
    const inbox = await json<ReadonlyArray<Record<string, unknown>>>(
      await api.get("/api/notifications", memberCookie),
    )
    const notification = inbox.find((item) => item.kind === "component")
    expect(notification).toMatchObject({
      entityId: null,
      groupKey: "component:probe:hello",
      payload: {
        componentId: "probe",
        title: "Probe says hello",
        body: "A note arrived",
        path: "/notes/1",
        count: 2,
      },
    })
    // Only the recipient sees it.
    const others = await json<ReadonlyArray<{ kind: string }>>(
      await api.get("/api/notifications", ownerCookie),
    )
    expect(others.some((item) => item.kind === "component")).toBe(false)
  })

  test("a realtime message goes to the addressed member only", async () => {
    const recipient = await subscribe(memberCookie)
    const bystander = await subscribe(ownerCookie)
    try {
      const response = await api.post(
        `/api/components/probe/realtime/${member.userId}`,
        ownerCookie,
      )
      expect(response.status).toBe(204)
      const event = await eventually(async () =>
        recipient.events.find((item) => item._tag === "ComponentRealtime"),
      )
      expect(event).toMatchObject({
        componentId: "probe",
        topic: "notes",
        data: { count: 1 },
        userId: member.userId,
      })
      // Not receiving has no signal to await; the recipient already got it, so a short wait suffices.
      await Bun.sleep(200)
      expect(bystander.events.some((item) => item._tag === "ComponentRealtime")).toBe(false)
    } finally {
      recipient.close()
      bystander.close()
    }
  })

  test("search asks the component, and a slow provider is cut off", async () => {
    await api.post("/api/components/probe/notes", memberCookie, { text: "findable thing" })
    const groups = await json<
      ReadonlyArray<{
        componentId: string
        title: string
        hits: ReadonlyArray<{ path: string; title: string }>
      }>
    >(await api.get("/api/search/components?q=findable", memberCookie))
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ componentId: "probe", title: "Probe notes" })
    expect(groups[0]?.hits.map((hit) => hit.title)).toEqual(["findable thing"])
    const started = Date.now()
    const slow = await api.get("/api/search/components?q=slow", memberCookie)
    expect(await json<unknown>(slow)).toEqual([])
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  test("trail entries name the component acting for the member", async () => {
    const page = await json<{
      events: ReadonlyArray<{
        action: string
        actorType: string
        actorId: string | null
        onBehalfOf: string | null
        meta: { component?: string; details?: Record<string, unknown> }
      }>
    }>(await api.get("/api/trail?action=component.probe.note.created", ownerCookie))
    expect(page.events.length).toBeGreaterThan(0)
    expect(page.events[0]).toMatchObject({
      actorType: "component",
      actorId: null,
      onBehalfOf: member.userId,
      meta: { component: "probe", details: expect.objectContaining({ componentId: "probe" }) },
    })
    const installed = await json<{
      events: ReadonlyArray<{ meta: { details?: Record<string, unknown> } }>
    }>(await api.get("/api/trail?action=component.installed", ownerCookie))
    expect(installed.events[0]?.meta.details).toMatchObject({
      componentId: "probe",
      version: "1.0.0",
    })
  })

  test("members are searched by name and email as the viewer's directory shows them", async () => {
    const guest = await addPerson(db, owner, "Gus Guest", "guest")
    const gone = await addPerson(db, owner, "Miles Gone", "member")
    await runAs(db, owner.actor)(identity.deactivateMember.execute(gone.userId))
    const search = async (viewer: string, q: string, limit = 10) =>
      json<ReadonlyArray<{ id: string; name: string; email: string | null }> | { error: string }>(
        await api.get(
          `/api/components/probe/users-search?${new URLSearchParams({ viewer, q, limit: String(limit) })}`,
          memberCookie,
        ),
      )
    const names = (result: Awaited<ReturnType<typeof search>>) =>
      Array.isArray(result) ? result.map((user) => user.name) : result
    const emails = (result: Awaited<ReturnType<typeof search>>) =>
      Array.isArray(result) ? result.map((user) => [user.name, user.email]) : result
    // By name, ignoring case; a deactivated member is left out.
    expect(names(await search(member.userId, "mi"))).toEqual(["Mia"])
    // Everyone active is listed to every viewer, guests included, as the app's directory does;
    // emails only to admins and the owner, and each person's own.
    expect(emails(await search(guest.userId, ""))).toEqual([
      ["Ada", null],
      ["Gus Guest", guest.email],
      ["Mia", null],
      ["Owner", null],
    ])
    expect(emails(await search(member.userId, ""))).toEqual([
      ["Ada", null],
      ["Gus Guest", null],
      ["Mia", member.email],
      ["Owner", null],
    ])
    expect(emails(await search(admin.userId, ""))).toEqual([
      ["Ada", admin.email],
      ["Gus Guest", guest.email],
      ["Mia", member.email],
      ["Owner", owner.email],
    ])
    // Emails match only where they are shown.
    expect(names(await search(admin.userId, "OWNER@example"))).toEqual(["Owner"])
    expect(names(await search(guest.userId, "owner@example"))).toEqual([])
    expect(names(await search(member.userId, "owner@example"))).toEqual([])
    expect(names(await search(member.userId, "@example"))).toEqual(["Mia"])
    // Those starting with the text come first; `limit` caps the list.
    expect(names(await search(member.userId, "a", 2))).toEqual(["Ada", "Mia"])
    // LIKE wildcards are literal.
    expect(names(await search(member.userId, "%"))).toEqual([])
    // An unknown, malformed or deactivated viewer gets nobody.
    expect(await search("00000000-0000-4000-8000-000000000000", "")).toEqual([])
    expect(await search("not-an-id", "")).toEqual([])
    expect(await search(gone.userId, "")).toEqual([])
    expect(await search(member.userId, "", 51)).toEqual({
      error: "A member search returns 1 to 50 people",
    })
  })

  test("teams are listed as the viewer may see them", async () => {
    const name = `Probe crew ${crypto.randomUUID().slice(0, 8)}`
    await runAs(
      db,
      owner.actor,
    )(identity.createTeam.execute({ name, slug: name.toLowerCase().replaceAll(" ", "-") }))
    const teams = async (viewer: string) =>
      json<ReadonlyArray<{ id: string; name: string; projectId: string | null }>>(
        await api.get(
          `/api/components/probe/teams?${new URLSearchParams({ viewer })}`,
          memberCookie,
        ),
      )
    // A workspace team is seen by every member.
    expect((await teams(member.userId)).find((team) => team.name === name)).toMatchObject({
      projectId: null,
    })
    // An unknown or malformed viewer sees none.
    expect(await teams("00000000-0000-4000-8000-000000000000")).toEqual([])
    expect(await teams("not-an-id")).toEqual([])
  })

  test("members and permissions are looked up for the component", async () => {
    expect(
      await json(await api.get(`/api/components/probe/users/${owner.userId}`, memberCookie)),
    ).toMatchObject({
      id: owner.userId,
      role: "owner",
    })
    expect(
      await json<unknown>(await api.get("/api/components/probe/users/not-an-id", memberCookie)),
    ).toBeNull()
    expect(
      await json(
        await api.get(
          "/api/components/probe/can/00000000-0000-4000-8000-000000000000",
          memberCookie,
        ),
      ),
    ).toEqual({ can: false })
  })

  test("rights on many items are answered at once as they are one by one", async () => {
    const create = async (name: string, visibility: string) =>
      (
        await json<{ id: string }>(
          await api.post("/api/projects", ownerCookie, { name, visibility }),
        )
      ).id
    const open = await create("Allowed open", "workspace")
    const closed = await create("Allowed closed", "restricted")
    const gone = await create("Allowed gone", "workspace")
    expect(
      (await api.post(`/api/projects/${gone}/delete`, ownerCookie, { confirm: "Allowed gone" }))
        .status,
    ).toBeLessThan(300)
    const ids = [open, closed, gone, "00000000-0000-4000-8000-000000000000", "not-an-id"]
    const ask = async (cookie: string, action: string) => {
      const answer = await json<{ allowed: string[]; can: string[] }>(
        await api.get(`/api/components/probe/allowed/${action}?ids=${ids.join(",")}`, cookie),
      )
      expect(answer.allowed.toSorted()).toEqual(answer.can.toSorted())
      return answer.allowed.toSorted()
    }
    expect(await ask(ownerCookie, "project.settings")).toEqual([open, closed].toSorted())
    expect(await ask(memberCookie, "project.read")).toEqual([open])
    expect(await ask(memberCookie, "project.settings")).toEqual([])
  })

  test("the network check refuses private addresses", async () => {
    const local = await api.get("/api/components/probe/resolve/127.0.0.1", memberCookie)
    expect(local.status).toBe(400)
    expect((await json(local)).error).toContain("private")
    expect((await api.get("/api/components/probe/resolve/localhost", memberCookie)).status).toBe(
      400,
    )
    const open = await json(
      await api.get("/api/components/probe/resolve/93.184.216.34", memberCookie),
    )
    expect(open).toEqual({ addresses: ["93.184.216.34"] })
  })

  test("a handler that throws or hangs answers 500 or 504 and the server goes on", async () => {
    expect((await api.get("/api/components/probe/throw", memberCookie)).status).toBe(500)
    const started = Date.now()
    expect((await api.get("/api/components/probe/slow", memberCookie)).status).toBe(504)
    expect(Date.now() - started).toBeLessThan(ROUTE_MS + 3_000)
    expect((await api.get("/healthz", null)).status).toBe(200)
    expect((await api.get("/api/components/probe/me", memberCookie)).status).toBe(200)
  })
})

describe("updates and failures", () => {
  const v2Migration = "alter table notes add column tag text;\n"

  test("an update deactivates the old version, migrates and starts the new one", async () => {
    const file = await buildProbe(bundled, {
      manifest: { version: "2.0.0" },
      files: { "migrations/0002_tags.sql": v2Migration },
    })
    const response = await install(file)
    expect(response.status).toBe(200)
    expect(await json(response)).toMatchObject({
      version: "2.0.0",
      status: "enabled",
      active: true,
    })
    expect(await json(await api.get("/api/components/probe/info", memberCookie))).toMatchObject({
      version: "2.0.0",
    })
    const ran = await probeSql<{ name: string }>(
      "select name from component_migrations where component_id = 'probe' order by name",
    )
    expect(ran.map((row) => row.name)).toEqual(["0001_init.sql", "0002_tags.sql"])
    // Data stays; the new column is there.
    const notes = await probeSql<{ body: string; tag: null }>(
      "select body, tag from component_probe.notes order by id",
    )
    expect(notes[0]).toEqual({ body: "first note", tag: null })
    // The new package's files have a new address; the old one is gone.
    const [listed] = await json<ReadonlyArray<{ web: string }>>(
      await api.get("/api/components", memberCookie),
    )
    expect(listed?.web).not.toBe(`/components/probe/${probeSha}/web.js`)
    expect((await api.get(listed?.web ?? "", memberCookie)).status).toBe(200)
    expect((await api.get(`/components/probe/${probeSha}/web.js`, memberCookie)).status).toBe(404)
  })

  test("a component the owner turned off stays off through an update, and runs the new version once on", async () => {
    expect((await api.confirmed("/api/admin/components/probe/disable", ownerCookie)).ok).toBe(true)
    const file = await buildProbe(bundled, {
      manifest: { version: "2.1.0" },
      files: { "migrations/0002_tags.sql": v2Migration },
    })
    const response = await install(file)
    expect(response.status).toBe(200)
    expect(await json(response)).toMatchObject({
      version: "2.1.0",
      status: "disabled",
      active: false,
    })
    expect((await api.get("/api/components/probe/info", memberCookie)).status).toBe(404)
    expect((await api.confirmed("/api/admin/components/probe/enable", ownerCookie)).ok).toBe(true)
    expect(await json(await api.get("/api/components/probe/info", memberCookie))).toMatchObject({
      version: "2.1.0",
    })
  })

  test("going back to an older version is refused", async () => {
    const response = await install(probeV1)
    expect(response.status).toBe(422)
    expect((await json(response)).message).toContain("not supported")
  })

  test("a failing migration rolls back and the old version keeps running", async () => {
    const file = await buildProbe(bundled, {
      manifest: { version: "3.0.0" },
      files: {
        "migrations/0002_tags.sql": v2Migration,
        "migrations/0003_broken.sql": "create table fine (id int);\nselect * from no_such_table;\n",
      },
    })
    const response = await install(file)
    expect(response.status).toBe(422)
    expect((await json(response)).message).toContain("0003_broken.sql")
    expect(await installedOf("probe")).toMatchObject({
      version: "2.1.0",
      status: "enabled",
      active: true,
    })
    expect(await json(await api.get("/api/components/probe/info", memberCookie))).toMatchObject({
      version: "2.1.0",
    })
    const tables = await probeSql<{ count: number }>(
      "select count(*)::int as count from information_schema.tables where table_schema = 'component_probe' and table_name = 'fine'",
    )
    expect(tables[0]?.count).toBe(0)
  })

  test("a version that fails to start after its migrations ran is left disabled", async () => {
    const file = await buildProbe(bundled, {
      manifest: { version: "4.0.0" },
      files: {
        "migrations/0002_tags.sql": v2Migration,
        "migrations/0003_more.sql": "alter table notes add column pinned boolean;\n",
        "src/server.ts": throwingServer("activate"),
      },
    })
    const response = await install(file)
    expect(response.status).toBe(422)
    const after = await installedOf("probe")
    expect(after).toMatchObject({ version: "4.0.0", status: "disabled", active: false })
    expect(after?.lastError).toContain("after its migrations ran")
    expect(after?.lastError).toContain("broken in activate")
    expect((await api.get("/api/components/probe/info", memberCookie)).status).toBe(404)

    const fixed = await buildProbe(bundled, {
      manifest: { version: "4.1.0" },
      files: {
        "migrations/0002_tags.sql": v2Migration,
        "migrations/0003_more.sql": "alter table notes add column pinned boolean;\n",
      },
    })
    expect((await install(fixed)).status).toBe(200)
    expect(await installedOf("probe")).toMatchObject({
      version: "4.1.0",
      status: "enabled",
      active: true,
    })
  })

  test("components that throw at import or in activate are marked failed, others go on", async () => {
    for (const [id, where] of [
      ["boom-import", "import"],
      ["boom-activate", "activate"],
    ] as const) {
      const file = await buildProbe(bundled, {
        manifest: {
          id,
          name: id,
          migrations: undefined,
          csp: undefined,
          contributes: undefined,
          permissionsPolicy: undefined,
        },
        files: { "src/server.ts": throwingServer(where) },
      })
      const response = await install(file)
      expect(response.status).toBe(422)
      const failed = await installedOf(id)
      expect(failed).toMatchObject({ status: "failed", active: false })
      expect(failed?.lastError).toContain(
        `broken ${where === "import" ? "at import" : "in activate"}`,
      )
    }
    expect((await api.get("/api/components/probe/me", memberCookie)).status).toBe(200)
    expect((await api.get("/healthz", null)).status).toBe(200)
  })
})

describe("disabling, uninstalling and purging", () => {
  test("disabling stops routes, events, schedules and jobs, which wait for it", async () => {
    const response = await api.post("/api/admin/components/probe/disable", ownerCookie)
    expect(response.status).toBe(200)
    expect(await json(response)).toMatchObject({ status: "disabled", active: false })
    expect((await api.get("/api/components/probe/me", memberCookie)).status).toBe(404)
    expect(await json<unknown>(await api.get("/api/components", memberCookie))).toEqual([])
    // Its notifications leave the inbox while it is off.
    const inbox = await json<ReadonlyArray<{ kind: string }>>(
      await api.get("/api/notifications", memberCookie),
    )
    expect(inbox.some((item) => item.kind === "component")).toBe(false)
    expect(await probeSql("select key from pgboss.schedule where name = 'component.job'")).toEqual(
      [],
    )
    const csp = (await api.get("/healthz", null)).headers.get("content-security-policy") ?? ""
    expect(csp).not.toContain("probe")

    const seenBefore = await probeSql<{ count: number }>(
      "select count(*)::int as count from component_probe.seen_events",
    )
    await api.patch("/api/me/profile", memberCookie, { title: "Still testing" })

    await sendJob("while off")
    // The job is put back for later, not run and not failed.
    await eventually(async () => {
      const [job] = await probeSql<{ state: string; parked: boolean }>(`
        select state, start_after > now() + interval '30 minutes' as parked from pgboss.job
        where name = 'component.job' and data->'data'->>'text' = 'while off'
        order by created_on desc limit 1`)
      return job?.state === "created" && job.parked ? job : undefined
    })
    expect(await jobRuns()).not.toContain("while off")
    const failed = await probeSql(
      "select 1 from pgboss.job where name = 'component.job' and state = 'failed'",
    )
    expect(failed).toEqual([])

    const enable = await api.confirmed("/api/admin/components/probe/enable", ownerCookie)
    expect(enable.status).toBe(200)
    expect(await json(enable)).toMatchObject({ status: "enabled", active: true })
    await eventually(async () => ((await jobRuns()).includes("while off") ? true : undefined))
    // The event published while it was off never reached it.
    const seenAfter = await probeSql<{ count: number }>(
      "select count(*)::int as count from component_probe.seen_events",
    )
    expect(seenAfter[0]?.count).toBe(seenBefore[0]?.count)
    expect(
      await probeSql<{ key: string }>(
        "select key from pgboss.schedule where name = 'component.job'",
      ),
    ).toEqual([{ key: "probe/tick" }])
  })

  test("enabling needs a fresh proof again", async () => {
    await api.post("/api/admin/components/probe/disable", ownerCookie)
    const wrong = await api.post("/api/admin/components/probe/enable", ownerCookie, undefined, {
      "reauth-proof": "nope nope nope",
    })
    expect(wrong.status).toBe(403)
    expect(await installedOf("probe")).toMatchObject({ status: "disabled" })
    expect((await api.confirmed("/api/admin/components/probe/enable", ownerCookie)).status).toBe(
      200,
    )
  })

  test("uninstalling removes the code and keeps the data", async () => {
    await api.put("/api/components/probe/secrets/kept", memberCookie, "still here")
    const response = await api.post("/api/admin/components/probe/uninstall", ownerCookie)
    expect(response.status).toBe(200)
    expect(await json(response)).toMatchObject({ status: "uninstalled", active: false })
    expect((await api.get("/api/components/probe/me", memberCookie)).status).toBe(404)
    const [row] = await probeSql<{ empty: boolean }>(
      "select package is null as empty from components where id = 'probe'",
    )
    expect(row?.empty).toBe(true)
    expect(
      await probeSql(
        "select name from component_secrets where component_id = 'probe' order by name",
      ),
    ).toEqual([{ name: "hook-token" }, { name: "kept" }])
    expect((await jobRuns()).length).toBeGreaterThan(0)
  })

  test("purging is confirmed by typing the id, and drops the schema, secrets, items, kinds and roles", async () => {
    // What the component registered and wrote into core before it was uninstalled.
    await probeSql(`insert into entity_types (type, component_id, container)
      values ('probe:box', 'probe', true), ('probe:note', 'probe', false)`)
    await probeSql(
      `insert into notification_kinds (kind, component_id) values ('probe:ping', 'probe')`,
    )
    const [box] = await probeSql<{ id: string }>(
      `insert into entities (type, title) values ('probe:box', 'Box') returning id`,
    )
    await probeSql(
      `insert into entities (type, title, parent_id) values ('probe:note', 'Note', '${box!.id}')`,
    )
    await probeSql(`insert into notifications (user_id, kind, group_key)
      values ('${owner.userId}', 'probe:ping', 'probe:ping')`)
    await probeSql(`insert into notification_prefs (user_id, kind, channel, enabled)
      values ('${owner.userId}', 'probe:ping', 'email', false)`)
    // Its permission, its role given to a member, and the permission inside a custom role.
    await probeSql(`insert into permissions (id, component_id, scope, grantable, default_roles, title, description)
      values ('probe:use', 'probe', 'workspace', true, '{owner,member}', '{"en":"Use"}', '{"en":""}')`)
    await probeSql(`insert into roles (id, kind, component_id, name, description)
      values ('probe:user', 'component', 'probe', '{"en":"User"}', '{"en":""}'),
        ('00000000-0000-7000-8000-0000000000aa', 'custom', null, '{"en":"Mixed"}', '{"en":""}')`)
    await probeSql(`insert into role_permissions (role_id, permission) values ('probe:user', 'probe:use'),
      ('00000000-0000-7000-8000-0000000000aa', 'probe:use'), ('00000000-0000-7000-8000-0000000000aa', 'trail.read')`)
    await probeSql(
      `insert into role_assignments (role_id, user_id) values ('probe:user', '${member.userId}')`,
    )
    const unconfirmed = await api.post("/api/admin/components/probe/purge", ownerCookie, {
      confirm: "yes",
    })
    expect(unconfirmed.status).toBe(422)
    expect(
      (
        await api.post("/api/admin/components/boom-import/purge", ownerCookie, {
          confirm: "boom-import",
        })
      ).status,
    ).toBe(422)
    const purged = await api.post("/api/admin/components/probe/purge", ownerCookie, {
      confirm: "probe",
    })
    expect(purged.status).toBe(200)
    expect(
      await probeSql(
        "select 1 from information_schema.schemata where schema_name = 'component_probe'",
      ),
    ).toEqual([])
    expect(await probeSql("select 1 from component_secrets where component_id = 'probe'")).toEqual(
      [],
    )
    expect(
      await probeSql("select 1 from component_migrations where component_id = 'probe'"),
    ).toEqual([])
    expect(await probeSql("select type from entities where type like 'probe:%'")).toEqual([])
    expect(await probeSql("select 1 from notifications where kind = 'probe:ping'")).toEqual([])
    expect(await probeSql("select 1 from notification_prefs where kind = 'probe:ping'")).toEqual([])
    expect(await probeSql("select 1 from entity_types where component_id = 'probe'")).toEqual([])
    expect(await probeSql("select 1 from notification_kinds where component_id = 'probe'")).toEqual(
      [],
    )
    expect(await probeSql("select id from permissions where component_id = 'probe'")).toEqual([])
    expect(await probeSql("select id from roles where component_id = 'probe'")).toEqual([])
    expect(await probeSql("select 1 from role_assignments where role_id = 'probe:user'")).toEqual(
      [],
    )
    // The custom role stays, without the purged permission.
    expect(
      await probeSql(
        "select permission from role_permissions where role_id = '00000000-0000-7000-8000-0000000000aa'",
      ),
    ).toEqual([{ permission: "trail.read" }])
    expect(await installedOf("probe")).toBeUndefined()
    const trail = await json<{ events: ReadonlyArray<unknown> }>(
      await api.get("/api/trail?action=component.purged", ownerCookie),
    )
    expect(trail.events).toHaveLength(1)
  })
})
