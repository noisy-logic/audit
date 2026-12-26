/**
 * Links to outside things, settings and a person's secrets through the real server, with a
 * component whose provider decides visibility from its own `rights` table:
 * - saving a message, task description, task comment, doc, doc comment or event records the
 *   address and its key, and installing the component picks up what was written before;
 * - each viewer gets their own answer (`visible` with a card, `hidden`, `connect`), also when
 *   they ask at the same time, and backlinks list only sources the viewer may see;
 * - a provider that hangs or throws leaves plain links within its time limit;
 * - a card's title and labels are stored nowhere: not in any table (documents, references,
 *   search text, notifications, audit entries, queued events), the trail or an export;
 * - notifications name the outside thing per recipient when shown;
 * - settings are checked, kept apart per scope, audited without secret values, never send a
 *   secret back and reach the component's change handler.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import * as projects from "@audit/application/projects/commands"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import { mkdir } from "node:fs/promises"
import { type RunningServer, startServer } from "../src/main.ts"
import { buildCustom, client, eventually, freePort, signIn } from "./component-helpers.ts"
import { subscribe, type TestServer } from "./rooms-world.ts"

const SERVER = `
export default {
  register: (host) => {
    host.links.provide("issue", {
      parse: (url) => {
        const [, repo, kind, number] = url.pathname.split("/")
        return kind === "issues" && /^[0-9]+$/.test(number ?? "") ? repo + "#" + number : null
      },
      resolve: async (keys, userId) => {
        await host.db.query("insert into calls (user_id, keys) values ($1, $2)", [userId, keys.join(",")])
        if (keys.some((key) => key.startsWith("hang#"))) await new Promise(() => {})
        if (keys.some((key) => key.startsWith("boom#"))) throw new Error("the provider broke")
        const linked = await host.db.query("select 1 from accounts where user_id = $1", [userId])
        const rights = await host.db.query("select repo from rights where user_id = $1", [userId])
        const repos = new Set(rights.map((row) => row.repo))
        const answers = {}
        for (const key of keys) {
          const [repo, number] = key.split("#")
          answers[key] = linked.length === 0
            ? { state: "connect", label: "Connect Git", path: "/connect" }
            : repos.has(repo)
              ? {
                  state: "visible",
                  resource: repo,
                  card: {
                    kind: { en: "Issue", "pt-BR": "Questão" },
                    title: "SECRET-TITLE " + key,
                    url: "https://git.example/" + repo + "/issues/" + number,
                    status: { label: { en: "Open", "pt-BR": "Aberta" }, tone: "open" },
                    labels: [{ name: "SECRET-LABEL", color: "#ff0000" }],
                    people: [{ name: "Octo", avatarUrl: "https://avatars.example/u/1" }],
                  },
                }
              : { state: "hidden", resource: repo }
        }
        return answers
      },
      search: async () => [
        { url: "https://git.example/repo-1/issues/1", card: { kind: { en: "Issue", "pt-BR": "Questão" }, title: "SECRET-TITLE picked", url: "https://git.example/repo-1/issues/1" } },
        { url: "https://elsewhere.example/1", card: { kind: "issue", title: "not ours", url: "https://elsewhere.example/1" } },
      ],
    })
    host.http.route("GET", "/item/:id", async ({ params, person }) =>
      Response.json(await host.items.get(person.userId, params.id)))
    host.http.route("POST", "/delegate", async ({ person }) =>
      Response.json({ id: await host.delegations.grant(person, "Watch issues") }))
    host.http.route("GET", "/delegations", async () =>
      Response.json((await host.delegations.list()).map((d) => ({ userId: d.userId, revoked: d.revokedAt !== null }))))
    host.delegations.onRevoked(async ({ delegationId, userId }) => {
      await host.db.query("insert into changes (scope, keys) values ($1, $2)", ["revoked", delegationId + ":" + userId])
    })
    host.settings.onChange(async (change) => {
      await host.db.query("insert into changes (scope, keys) values ($1, $2)", [change.scope, change.keys.join(",")])
    })
    host.http.route("POST", "/token", async ({ request, person }) => {
      await host.secrets.forUser(person.userId).set("token", (await request.json()).token)
      return new Response(null, { status: 204 })
    })
    host.http.route("GET", "/token", async ({ person }) =>
      Response.json({ token: await host.secrets.forUser(person.userId).get("token") }))
    host.http.route("POST", "/invalidate", async ({ request }) => {
      const body = await request.json()
      if (body.viewer) await host.links.invalidateViewer(body.viewer, "issue", body.keys)
      else await host.links.invalidate("issue", body.keys)
      return new Response(null, { status: 204 })
    })
    host.http.route("POST", "/notify", async ({ request }) => {
      const body = await request.json()
      await host.notifications.send({
        userId: body.userId,
        title: "Review {link}",
        body: "Someone asked about {link}",
        path: "/",
        link: { id: "issue", key: body.key },
      })
      return new Response(null, { status: 204 })
    })
    host.http.route("POST", "/move", async ({ request, person }) => {
      const body = await request.json()
      await host.tasks.move(person, body.taskId, body.columnId, {
        reason: { text: { en: "Closed with {link}", "pt-BR": "Fechada com {link}" }, link: { id: "issue", key: body.key } },
      })
      return new Response(null, { status: 204 })
    })
    host.http.route("GET", "/settings", async ({ person }) =>
      Response.json({
        workspace: await host.settings.workspace.all(),
        mine: await host.settings.user(person.userId).all(),
      }))
  },
}
`

const MIGRATION = `
create table calls (id serial primary key, user_id uuid not null, keys text not null);
create table rights (user_id uuid not null, repo text not null);
create table accounts (user_id uuid primary key, login text not null);
create table changes (id serial primary key, scope text not null, keys text not null);
`

const SETTINGS = {
  workspace: [
    { key: "base_url", label: "Address", type: "url", default: "https://git.example" },
    { key: "app_secret", label: "App secret", type: "secret" },
    {
      key: "mode",
      label: "Mode",
      type: "select",
      options: [
        { value: "a", label: "A" },
        { value: "b", label: "B" },
      ],
    },
  ],
  user: [{ key: "notify", label: "Notify me", type: "boolean", default: true }],
  project: [{ key: "repo", label: "Repository", type: "string" }],
}

let db: TestDatabase
let running: RunningServer
let origin: string
let api: ReturnType<typeof client>
let owner: Person
let member: Person
let stranger: Person
let ownerCookie: string
let memberCookie: string
let strangerCookie: string
let projectId: string
let boardId: string
let channelId: string
let privateChannelId: string

const KEY = (local: string) => `git:issue:${local}`
const url = (repo: string, number: number) => `https://git.example/${repo}/issues/${number}`

const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
})

const linkDoc = (text: string, href: string) => ({
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text, marks: [{ type: "link", attrs: { href } }] }],
    },
  ],
})

const json = async <A>(response: Response): Promise<A> => {
  expect(response.status).toBeLessThan(300)
  return (await response.json()) as A
}

type Views = Record<
  string,
  {
    state: string
    card?: {
      kind: string
      title: string
      status?: { label: string }
      people?: Array<{ avatarUrl?: string }>
    }
  }
>

const resolve = (cookie: string, keys: ReadonlyArray<string>) =>
  api.post("/api/links/resolve", cookie, { keys }).then((response) => json<Views>(response))

const references = (key: string) =>
  db.superuser
    .unsafe<Array<{ source_id: string; snippet: string; target_title: string | null }>>(
      `select source_id::text, snippet, target_title from public."references" where target_key = '${key}' order by source_id`,
    )
    .then((rows) => [...rows])

const calls = async () =>
  (
    await db.superuser.unsafe<Array<{ n: number }>>(
      "select count(*)::int as n from component_git.calls",
    )
  )[0]!.n

const backlinks = (cookie: string) =>
  api
    .get(`/api/links/backlinks?key=${encodeURIComponent(KEY("repo-1#7"))}`, cookie)
    .then((response) => json<Array<{ type: string; items: Array<unknown> }>>(response))

const inbox = async (cookie: string) =>
  (
    await json<Array<{ kind: string; payload: { title: string; body: string } }>>(
      await api.get("/api/notifications", cookie),
    )
  ).find((notification) => notification.kind === "component")!.payload

const sql = (text: string) => db.superuser.unsafe(text)

beforeAll(async () => {
  db = await makeTestDatabase()
  await mkdir(db.config.componentsDir, { recursive: true })
  const file = await buildCustom(
    db.config.componentsDir,
    "git",
    SERVER,
    {
      migrations: "migrations",
      contributes: {
        links: [
          { id: "issue", title: "Issues", patterns: ["https://git.example/:repo/issues/:number"] },
        ],
        settings: SETTINGS,
        personalData: [{ table: "accounts", column: "user_id" }],
      },
    },
    { "migrations/0001_tables.sql": MIGRATION },
  )
  const port = freePort()
  origin = `http://localhost:${port}`
  api = client(origin)
  running = await startServer(
    { ...db.config, port, url: new URL(origin) },
    { gracefulStopMs: 500, componentLimits: { resolveMs: 400 } },
  )
  owner = await setupWorkspace(db)
  member = await addPerson(db, owner, "Mia", "member")
  stranger = await addPerson(db, owner, "Sam", "member")
  ownerCookie = await signIn(origin, owner.email)
  memberCookie = await signIn(origin, member.email)
  strangerCookie = await signIn(origin, stranger.email)
  const project = await runAs(
    db,
    owner.actor,
  )(projects.createProject.execute({ key: "ENG", name: "Engineering" }))
  projectId = project.id
  boardId = project.defaultBoardId!
  channelId = (
    await json<{ id: string }>(
      await api.post("/api/chat/channels", ownerCookie, { name: "general", kind: "public" }),
    )
  ).id
  privateChannelId = (
    await json<{ id: string }>(
      await api.post("/api/chat/channels", ownerCookie, { name: "secret", kind: "private" }),
    )
  ).id
  // Written before the component is installed: picked up in the background afterwards.
  await json(
    await api.post(`/api/chat/channels/${channelId}/messages`, memberCookie, {
      body: doc(`Before install: ${url("repo-1", 1)}.`),
    }),
  )
  // The bundled calendar, which a fresh workspace starts without: an event written through it.
  expect((await api.confirmed("/api/admin/components/calendar/enable", ownerCookie)).status).toBe(
    200,
  )
  const calendarId = (
    await json<{ id: string }>(
      await api.post("/api/components/calendar/calendars", ownerCookie, {
        name: "Team",
        color: "#336699",
      }),
    )
  ).id
  await json(
    await api.post(`/api/components/calendar/calendars/${calendarId}/events`, ownerCookie, {
      title: "Review",
      startsAt: "2027-01-04T10:00:00Z",
      endsAt: "2027-01-04T11:00:00Z",
      allDay: false,
      timezone: "UTC",
      rrule: null,
      location: "",
      description: doc(`Agenda ${url("repo-2", 5)}`),
      attendees: [],
      reminders: [],
    }),
  )
  const installed = await api.install(file, ownerCookie)
  expect(installed.status).toBe(200)
  // Cards are answered only for keys written where the person reads: these are, for everyone.
  await json(
    await api.post(`/api/chat/channels/${channelId}/messages`, ownerCookie, {
      body: doc([url("repo-2", 5), url("repo-3", 1), url("hang", 1), url("boom", 1)].join(" and ")),
    }),
  )
  await sql(`
    insert into component_git.accounts values ('${owner.userId}', 'own'), ('${member.userId}', 'mia');
    insert into component_git.rights values
      ('${owner.userId}', 'repo-1'), ('${owner.userId}', 'repo-2'), ('${member.userId}', 'repo-2');`)
}, 120_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
})

test("installing picks up addresses written before, in messages and events", async () => {
  const message = await eventually(async () => {
    const rows = await references(KEY("repo-1#1"))
    return rows.length > 0 ? rows : undefined
  })
  // The address as written, without the sentence's full stop, and nothing else.
  expect(message).toEqual([
    { source_id: expect.any(String), snippet: url("repo-1", 1), target_title: null },
  ])
  await eventually(async () => ((await references(KEY("repo-2#5"))).length > 0 ? true : undefined))
})

test("saving a message, task, comments and a doc records the address and its key", async () => {
  await json(
    await api.post(`/api/chat/channels/${privateChannelId}/messages`, ownerCookie, {
      body: linkDoc("the issue", url("repo-1", 7)),
    }),
  )
  const task = await json<{ id: string }>(
    await api.post(`/api/boards/${boardId}/tasks`, ownerCookie, {
      title: "Track it",
      description: doc(`See ${url("repo-2", 8)}`),
    }),
  )
  await json(
    await api.post(`/api/tasks/${task.id}/comments`, ownerCookie, {
      body: doc(`Also ${url("repo-2", 9)} and again ${url("repo-2", 9)}`),
    }),
  )
  const imported = await json<{ id?: string; docId?: string }>(
    await api.post("/api/docs/import", ownerCookie, {
      parentId: projectId,
      title: "Notes",
      markdown: `Spec: ${url("repo-1", 10)}`,
    }),
  )
  const docId = imported.id ?? imported.docId!
  await json(
    await api.post(`/api/docs/${docId}/comments`, ownerCookie, {
      body: doc(`Ref ${url("repo-1", 11)}`),
    }),
  )
  for (const local of ["repo-1#7", "repo-2#8", "repo-2#9", "repo-1#10", "repo-1#11"]) {
    const rows = await references(KEY(local))
    expect({ local, count: rows.length, title: rows[0]?.target_title ?? null }).toEqual({
      local,
      count: 1,
      title: null,
    })
  }
  // Editing the text away removes the reference.
  await json(
    await api.patch(`/api/tasks/${task.id}`, ownerCookie, { description: doc("No link now") }),
  )
  expect(await references(KEY("repo-2#8"))).toEqual([])
})

test("each viewer gets their own answer, also when they ask at the same time", async () => {
  const keys = [KEY("repo-1#1"), KEY("repo-2#5"), KEY("repo-3#1"), "git:issue:", "other:x:y"]
  const asks = Array.from(
    { length: 24 },
    (_, at) => [ownerCookie, memberCookie, strangerCookie][at % 3]!,
  ).toSorted(() => Math.random() - 0.5)
  const answers = await Promise.all(
    asks.map(async (cookie) => ({ cookie, views: await resolve(cookie, keys) })),
  )
  for (const { cookie, views } of answers) {
    const states = keys.map((key) => views[key]?.state)
    if (cookie === ownerCookie)
      expect(states).toEqual(["visible", "visible", "hidden", "hidden", "hidden"])
    if (cookie === memberCookie)
      expect(states).toEqual(["hidden", "visible", "hidden", "hidden", "hidden"])
    if (cookie === strangerCookie)
      expect(states).toEqual(["connect", "connect", "connect", "hidden", "hidden"])
  }
  const own = answers.find((answer) => answer.cookie === ownerCookie)!.views[KEY("repo-1#1")]!
  expect(own.card?.title).toBe("SECRET-TITLE repo-1#1")
  // The avatar loads through the server, never from the outside host.
  expect(own.card?.people?.[0]?.avatarUrl).toStartWith("/api/links/image/")
  const image = own.card!.people![0]!.avatarUrl!
  expect((await api.get(image, null)).status).toBe(401)
  expect((await api.get("/api/links/image/forged.token", ownerCookie)).status).toBe(404)
})

test("a key is answered only where the person reads it written; others look the same", async () => {
  await json(
    await api.post(`/api/chat/channels/${privateChannelId}/messages`, ownerCookie, {
      body: doc(`Private: ${url("repo-2", 77)}`),
    }),
  )
  const before = await calls()
  // Mia may see repo-2 on Git, but not the private channel: written only there, or nowhere, the
  // key is hidden for her without the provider being asked.
  const views = await resolve(memberCookie, [KEY("repo-2#77"), KEY("repo-2#78")])
  expect(views).toEqual({
    [KEY("repo-2#77")]: { state: "hidden" },
    [KEY("repo-2#78")]: { state: "hidden" },
  })
  expect(await calls()).toBe(before)
  expect((await resolve(ownerCookie, [KEY("repo-2#77")]))[KEY("repo-2#77")]?.state).toBe("visible")
  // What she is writing herself is previewed by its address, under the key a save would record.
  const previews = await json<Array<{ url: string; key: string; view: { state: string } }>>(
    await api.post("/api/links/preview", memberCookie, {
      addresses: [url("repo-2", 78), "https://elsewhere.example/repo-2/issues/78"],
    }),
  )
  expect(previews).toEqual([
    {
      url: url("repo-2", 78),
      key: KEY("repo-2#78"),
      view: expect.objectContaining({ state: "visible" }),
    },
  ])
})

test("a provider that hangs or throws leaves plain links within its time limit", async () => {
  const started = Date.now()
  const views = await resolve(ownerCookie, [KEY("hang#1"), KEY("repo-1#1")])
  expect(Date.now() - started).toBeLessThan(2_000)
  expect(views[KEY("hang#1")]).toEqual({ state: "hidden" })
  const broken = await resolve(ownerCookie, [KEY("boom#1")])
  expect(broken[KEY("boom#1")]).toEqual({ state: "hidden" })
})

test("invalidating by viewer asks the provider again for that viewer only", async () => {
  await sql(`delete from component_git.rights where user_id = '${member.userId}'`)
  expect((await resolve(memberCookie, [KEY("repo-2#5")]))[KEY("repo-2#5")]?.state).toBe("visible")
  expect(
    (
      await api.post("/api/components/git/invalidate", ownerCookie, {
        viewer: member.userId,
        keys: ["repo-2#5"],
      })
    ).status,
  ).toBe(204)
  expect((await resolve(memberCookie, [KEY("repo-2#5")]))[KEY("repo-2#5")]?.state).toBe("hidden")
  expect((await resolve(ownerCookie, [KEY("repo-2#5")]))[KEY("repo-2#5")]?.state).toBe("visible")
  await sql(`insert into component_git.rights values ('${member.userId}', 'repo-2')`)
  // Kept until the provider says what changed: all of the viewer's answers here.
  expect((await resolve(memberCookie, [KEY("repo-2#5")]))[KEY("repo-2#5")]?.state).toBe("hidden")
  await api.post("/api/components/git/invalidate", ownerCookie, { viewer: member.userId })
  expect((await resolve(memberCookie, [KEY("repo-2#5")]))[KEY("repo-2#5")]?.state).toBe("visible")
  // A changed thing is fetched again for whoever looks next.
  const before = await calls()
  await resolve(ownerCookie, [KEY("repo-2#5")])
  expect(await calls()).toBe(before)
  await api.post("/api/components/git/invalidate", ownerCookie, { keys: ["repo-2#5"] })
  await resolve(ownerCookie, [KEY("repo-2#5")])
  expect(await calls()).toBe(before + 1)
})

/** The component pushes a tab received: their topic and keys. */
const notices = (tab: { events: Array<Record<string, unknown>> }) =>
  tab.events
    .filter((event) => event._tag === "ComponentRealtime")
    .map((event) => ({
      topic: event.topic,
      keys:
        typeof event.data === "object" && event.data !== null && "keys" in event.data
          ? event.data.keys
          : null,
    }))

test("a change reaches only the tabs that resolved the key, and nobody else", async () => {
  const live = {
    owner: await subscribe({ origin } as TestServer, ownerCookie),
    member: await subscribe({ origin } as TestServer, memberCookie),
    stranger: await subscribe({ origin } as TestServer, strangerCookie),
  }
  // The owner is shown the card; Mia may not see repo-1; Sam never asked.
  expect((await resolve(ownerCookie, [KEY("repo-1#1")]))[KEY("repo-1#1")]?.state).toBe("visible")
  expect((await resolve(memberCookie, [KEY("repo-1#1")]))[KEY("repo-1#1")]?.state).toBe("hidden")
  await api.post("/api/components/git/invalidate", ownerCookie, { keys: ["repo-1#1"] })
  expect(
    await eventually(async () =>
      notices(live.owner).length > 0 ? notices(live.owner) : undefined,
    ),
  ).toEqual([{ topic: "links.changed", keys: [KEY("repo-1#1")] }])
  // What Mia may see changes: only her tab hears of it, with the keys she asked for.
  await api.post("/api/components/git/invalidate", ownerCookie, { viewer: member.userId })
  const hers = await eventually(async () =>
    notices(live.member).length > 0 ? notices(live.member) : undefined,
  )
  expect(hers).toEqual([
    { topic: "links.changed", keys: expect.arrayContaining([KEY("repo-1#1")]) },
  ])
  // Sam was shown no card: the content change never reached him. His own change comes after
  // both, in order, so anything stray would be in his tab by then.
  await api.post("/api/components/git/invalidate", ownerCookie, { viewer: stranger.userId })
  const his = await eventually(async () =>
    notices(live.stranger).length > 0 ? notices(live.stranger) : undefined,
  )
  expect(his).toEqual([{ topic: "links.changed", keys: expect.arrayContaining([KEY("repo-1#1")]) }])
  expect(notices(live.owner)).toHaveLength(1)
  for (const tab of Object.values(live)) tab.close()
})

test("backlinks list only the sources the viewer may see", async () => {
  expect((await backlinks(ownerCookie)).flatMap((group) => group.items)).toHaveLength(1)
  expect(await backlinks(memberCookie)).toEqual([])
})

test("the picker answers the provider's matches as keys", async () => {
  const found = await json<Array<{ key: string; url: string }>>(
    await api.get("/api/links/search?component=git&link=issue&q=bug", ownerCookie),
  )
  expect(found.map((item) => item.key)).toEqual([KEY("repo-1#1")])
})

test("a card's own texts are in each reader's language, in cards and the picker", async () => {
  await sql(`update public.user_profiles set locale = 'pt-BR' where user_id = '${member.userId}'`)
  const texts = async (cookie: string) => {
    const view = (await resolve(cookie, [KEY("repo-2#5")]))[KEY("repo-2#5")]
    return { kind: view?.card?.kind, status: view?.card?.status?.label }
  }
  expect(await texts(ownerCookie)).toEqual({ kind: "Issue", status: "Open" })
  expect(await texts(memberCookie)).toEqual({ kind: "Questão", status: "Aberta" })
  const picked = await json<Array<{ card: { kind: string } }>>(
    await api.get("/api/links/search?component=git&link=issue&q=bug", memberCookie),
  )
  expect(picked.map((item) => item.card.kind)).toEqual(["Questão"])
  await sql(`update public.user_profiles set locale = null where user_id = '${member.userId}'`)
})

test("a component's reason names the outside thing in the task's history per reader", async () => {
  const task = await json<{ id: string }>(
    await api.post(`/api/boards/${boardId}/tasks`, ownerCookie, { title: "Tracked" }),
  )
  const [column] = await sql(
    `select id::text from public.board_columns where board_id = '${boardId}' and category = 'done'`,
  )
  expect(
    (
      await api.post("/api/components/git/move", ownerCookie, {
        taskId: task.id,
        columnId: column!.id,
        key: "repo-1#1",
      })
    ).status,
  ).toBe(204)
  await sql(`update public.user_profiles set locale = 'pt-BR' where user_id = '${member.userId}'`)
  const reason = async (cookie: string) =>
    (
      await json<{ activity: Array<{ action: string; reason?: string }> }>(
        await api.get(`/api/tasks/${task.id}`, cookie),
      )
    ).activity.find((entry) => entry.action === "task.moved")?.reason
  // The owner may see repo-1 on Git; Mia may not, and reads in Portuguese.
  expect(await reason(ownerCookie)).toBe("Closed with SECRET-TITLE repo-1#1")
  expect(await reason(memberCookie)).toBe("Fechada com um item vinculado")
  // The audit log shows it as its reader reads it, never the key.
  const logged = await (await api.get("/api/trail?action=task.moved", ownerCookie)).text()
  expect(logged).toContain("Closed with SECRET-TITLE repo-1#1")
  expect(logged).not.toContain(KEY("repo-1#1"))
  // Only the key is stored with the change.
  const [stored] = await sql(
    `select meta->'details'->'reason' as reason from public.trail_events
     where entity_id = '${task.id}' and action = 'task.moved'`,
  )
  expect(stored!.reason).toEqual({
    text: { en: "Closed with {link}", "pt-BR": "Fechada com {link}" },
    link: KEY("repo-1#1"),
  })
  await sql(`update public.user_profiles set locale = null where user_id = '${member.userId}'`)
})

test("notifications name the outside thing per recipient", async () => {
  for (const person of [owner, member]) {
    expect(
      (
        await api.post("/api/components/git/notify", ownerCookie, {
          userId: person.userId,
          key: "repo-1#1",
        })
      ).status,
    ).toBe(204)
  }
  expect(await inbox(ownerCookie)).toMatchObject({
    title: "Review SECRET-TITLE repo-1#1",
    body: "Someone asked about SECRET-TITLE repo-1#1",
  })
  expect(await inbox(memberCookie)).toMatchObject({
    title: "Review a linked item",
    body: "Someone asked about a linked item",
  })
})

test("settings are checked, scoped, audited without secrets and reach the component", async () => {
  const path = "/api/component-settings/git"
  expect((await api.get(`${path}/workspace`, memberCookie)).status).toBe(403)
  const before = await json<{ values: object; secrets: object }>(
    await api.get(`${path}/workspace`, ownerCookie),
  )
  expect(before).toMatchObject({
    values: { base_url: "https://git.example" },
    secrets: { app_secret: false },
  })
  expect((await api.put(`${path}/workspace`, ownerCookie, { values: { mode: "z" } })).status).toBe(
    422,
  )
  expect((await api.put(`${path}/workspace`, ownerCookie, { values: { unknown: 1 } })).status).toBe(
    422,
  )
  const saved = await json<{ values: Record<string, unknown>; secrets: object }>(
    await api.put(`${path}/workspace`, ownerCookie, {
      values: { app_secret: "s3cr3t-app-value", mode: "b" },
    }),
  )
  expect(saved.secrets).toEqual({ app_secret: true })
  expect(saved.values).toEqual({ base_url: "https://git.example", mode: "b" })
  expect(JSON.stringify(saved)).not.toContain("s3cr3t")
  expect(
    await json(await api.put(`${path}/me`, memberCookie, { values: { notify: false } })),
  ).toMatchObject({ values: { notify: false } })
  expect(
    (await api.put(`${path}/projects/${projectId}`, memberCookie, { values: { repo: "x" } }))
      .status,
  ).toBeGreaterThanOrEqual(403)
  await json(await api.put(`${path}/projects/${projectId}`, ownerCookie, { values: { repo: "x" } }))
  // The component reads every scope, the secret included.
  expect(await json(await api.get("/api/components/git/settings", memberCookie))).toEqual({
    workspace: { base_url: "https://git.example", app_secret: "s3cr3t-app-value", mode: "b" },
    mine: { notify: false },
  })
  const changes = await eventually(async () => {
    const rows = await sql("select scope, keys from component_git.changes order by id")
    return rows.length >= 3 ? rows : undefined
  })
  expect(changes).toEqual([
    { scope: "workspace", keys: "app_secret,mode" },
    { scope: "user", keys: "notify" },
    { scope: "project", keys: "repo" },
  ])
  const trail = await sql(
    `select meta::text as meta from public.trail_events where action = 'component.settings.changed'`,
  )
  expect(trail.length).toBe(3)
  // The trail lists what changed; a secret only as set.
  const listed = await json<{
    items: Array<{ action: string; details?: unknown; meta?: unknown }>
  }>(await api.get("/api/trail?action=component.settings.changed", ownerCookie))
  expect(JSON.stringify(listed)).not.toContain("s3cr3t")
})

test("a person's secret is theirs alone and goes with them", async () => {
  expect(
    (await api.post("/api/components/git/token", memberCookie, { token: "mia-token-1" })).status,
  ).toBe(204)
  expect(await json(await api.get("/api/components/git/token", memberCookie))).toEqual({
    token: "mia-token-1",
  })
  expect(await json(await api.get("/api/components/git/token", ownerCookie))).toEqual({
    token: null,
  })
})

test("a card's title and labels, and secret values, are stored nowhere", async () => {
  // Read every export and trail page a person can reach before scanning the database.
  for (const cookie of [ownerCookie, memberCookie]) {
    const exported = await api.get("/api/me/export", cookie)
    expect(exported.status).toBe(200)
    const text = await exported.text()
    expect(text).not.toContain("SECRET-")
    expect(text).not.toContain("s3cr3t")
  }
  // The owner reads a component's reason with the title they may see; nothing else names it.
  expect(
    (await (await api.get("/api/trail", ownerCookie)).text()).replaceAll(
      "Closed with SECRET-TITLE repo-1#1",
      "",
    ),
  ).not.toContain("SECRET-")
  const columns = await sql(`
    select table_schema, table_name, column_name from information_schema.columns
    where table_schema in ('public', 'pgboss')
      and data_type in ('text', 'jsonb', 'json', 'character varying', 'tsvector', 'ARRAY')`)
  const found: Array<string> = []
  for (const { table_schema, table_name, column_name } of columns as Array<
    Record<string, string>
  >) {
    const [row] = await db.superuser.unsafe<Array<{ n: number }>>(
      `select count(*)::int as n from "${table_schema}"."${table_name}"
       where "${column_name}"::text ~* '(secret-title|secret-label|s3cr3t)'`,
    )
    if ((row?.n ?? 0) > 0) found.push(`${table_schema}.${table_name}.${column_name}`)
  }
  expect(found).toEqual([])
})

test("items.get answers what the person may see; a revoked delegation reaches the component", async () => {
  expect(
    await json(await api.get(`/api/components/git/item/${projectId}`, ownerCookie)),
  ).toMatchObject({
    id: projectId,
    type: "project",
    projectId,
  })
  expect(
    await json(await api.get(`/api/components/git/item/${privateChannelId}`, strangerCookie)),
  ).toBeNull()
  const { id } = await json<{ id: string }>(
    await api.post("/api/components/git/delegate", ownerCookie),
  )
  expect(await json(await api.get("/api/components/git/delegations", ownerCookie))).toEqual([
    { userId: owner.userId, revoked: false },
  ])
  expect((await api.post(`/api/delegations/${id}/revoke`, ownerCookie)).status).toBe(200)
  expect(
    await eventually(async () => {
      const rows = await sql("select keys from component_git.changes where scope = 'revoked'")
      return rows.length > 0 ? rows : undefined
    }),
  ).toEqual([{ keys: `${id}:${owner.userId}` }])
  expect(await json(await api.get("/api/components/git/delegations", ownerCookie))).toEqual([
    { userId: owner.userId, revoked: true },
  ])
  // An admin ending someone else's tells the component too.
  const theirs = await json<{ id: string }>(
    await api.post("/api/components/git/delegate", memberCookie),
  )
  expect((await api.post(`/api/admin/delegations/${theirs.id}/revoke`, ownerCookie)).status).toBe(
    200,
  )
  expect(
    await eventually(async () => {
      const rows = await sql("select keys from component_git.changes where scope = 'revoked'")
      return rows.length > 1 ? rows.map((row: { keys: string }) => row.keys) : undefined
    }),
  ).toContain(`${theirs.id}:${member.userId}`)
})

test("deleting a person deletes their secrets and their rows, with the component disabled", async () => {
  expect((await api.post("/api/admin/components/git/disable", ownerCookie)).status).toBe(200)
  expect((await api.delete(`/api/members/${member.userId}`, ownerCookie)).status).toBeLessThan(300)
  expect(
    await sql(`select name from public.component_secrets where user_id = '${member.userId}'`),
  ).toEqual([])
  expect(
    await sql(`select key from public.component_settings where user_id = '${member.userId}'`),
  ).toEqual([])
  expect(await sql(`select login from component_git.accounts order by login`)).toEqual([
    { login: "own" },
  ])
  // Its references stay while it is disabled.
  expect((await references(KEY("repo-1#7"))).length).toBe(1)
})
