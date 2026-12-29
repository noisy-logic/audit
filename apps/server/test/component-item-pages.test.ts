/**
 * Reading many items and links at once, as a component does for a person through the real server:
 * `items.list` and `items.describe`, and `references.page` from or to the items asked for or only
 * among them. An item the person may not read counts for nothing: neither as an item nor as an
 * end of a link, and asking for it changes no answer. Pages, read to the end, hold each link once.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { importDoc, setDocRestricted } from "@audit/application/docs/commands"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { EntityId } from "@audit/domain/ids"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import { mkdir } from "node:fs/promises"
import { type RunningServer, startServer } from "../src/main.ts"
import { buildCustom, client, freePort, signIn } from "./component-helpers.ts"

const SERVER = `
const attempt = async (work) => {
  try {
    return Response.json({ ok: await work() })
  } catch (error) {
    return Response.json({ error: String(error.message ?? error) })
  }
}
export default {
  activate: async (host) => {
    host.http.route("POST", "/references", async ({ request, person }) =>
      attempt(async () => host.references.page(person.userId, await request.json())))
    host.http.route("POST", "/list", async ({ request, person }) =>
      attempt(async () => host.items.list(person.userId, await request.json())))
    host.http.route("POST", "/describe", async ({ request, person }) =>
      attempt(async () => host.items.describe(person.userId, (await request.json()).ids)))
  },
}
`

interface Link {
  readonly sourceId: string
  readonly targetId: string
  readonly kind: string
}

let db: TestDatabase
let running: RunningServer
let api: ReturnType<typeof client>
let owner: Person
let memberCookie: string
const docs: Record<"a" | "b" | "c" | "secret", string> = { a: "", b: "", c: "", secret: "" }

const call = async (path: string, body: unknown) => {
  const response = await api.post(`/api/components/pages${path}`, memberCookie, body)
  expect(response.status).toBe(200)
  return (await response.json()) as { ok?: unknown; error?: string }
}

/** Every page of `references.page` for `query`, `limit` a page. */
const allPages = async (query: Record<string, unknown>, limit: number) => {
  const links: Array<Link> = []
  let after: string | null = null
  let pages = 0
  do {
    const answer = await call("/references", { ...query, after, limit })
    const page = answer.ok as { references: ReadonlyArray<Link>; next: string | null }
    links.push(...page.references)
    after = page.next
    pages++
  } while (after !== null)
  return { links, pages }
}

const link = (source: keyof typeof docs, target: keyof typeof docs, kind = "wikilink") => ({
  sourceId: docs[source],
  targetId: docs[target],
  kind,
})

const sorted = (links: ReadonlyArray<Link>) =>
  links.toSorted(
    (x, y) =>
      x.sourceId.localeCompare(y.sourceId) ||
      x.targetId.localeCompare(y.targetId) ||
      x.kind.localeCompare(y.kind),
  )

beforeAll(async () => {
  db = await makeTestDatabase()
  await mkdir(db.config.componentsDir, { recursive: true })
  const bundle = await buildCustom(db.config.componentsDir, "pages", SERVER, {
    permissions: ["members.read", "content.read"],
  })
  const port = freePort()
  const origin = `http://localhost:${port}`
  api = client(origin)
  running = await startServer({ ...db.config, port, url: new URL(origin) }, { gracefulStopMs: 500 })
  owner = await setupWorkspace(db)
  const member = await addPerson(db, owner, "Mia Lund", "member")
  const ownerCookie = await signIn(origin, owner.email)
  memberCookie = await signIn(origin, member.email)
  expect((await api.install(bundle, ownerCookie)).status).toBe(200)

  const as = runAs(db, owner.actor)
  for (const key of ["a", "b", "c", "secret"] as const) {
    docs[key] = (
      await as(
        importDoc.execute({
          parentId: WORKSPACE_SPACE_ID as EntityId,
          title: `Doc ${key}`,
          markdown: "Plain.",
        }),
      )
    ).id
  }
  await as(setDocRestricted.execute({ docId: docs.secret as never, restricted: true }))
  // a → b twice (two anchors, one link), a → b as a mention too, b → c, c → a, a → itself, and
  // the restricted doc linked both ways.
  const rows: ReadonlyArray<readonly [string, string, string, string]> = [
    [docs.a, docs.b, "wikilink", ""],
    [docs.a, docs.b, "wikilink", "intro"],
    [docs.a, docs.b, "mention", ""],
    [docs.b, docs.c, "wikilink", ""],
    [docs.c, docs.a, "wikilink", ""],
    [docs.a, docs.a, "wikilink", ""],
    [docs.a, docs.secret, "wikilink", ""],
    [docs.secret, docs.c, "wikilink", ""],
  ]
  for (const [source, target, kind, anchor] of rows) {
    await db.superuser`
      insert into public."references" (source_id, target_id, kind, target_anchor)
      values (${source}::uuid, ${target}::uuid, ${kind}, ${anchor === "" ? null : anchor})`
  }
}, 120_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
})

test("references.page among the items asked reads each readable link once, a hidden end never", async () => {
  const everything = [docs.a, docs.b, docs.c, docs.secret]
  const expected = sorted([
    link("a", "a"),
    link("a", "b", "mention"),
    link("a", "b"),
    link("b", "c"),
    link("c", "a"),
  ])
  const whole = await allPages({ itemIds: everything, among: true }, 50_000)
  expect(whole).toEqual({ links: expected, pages: 1 })
  // A page at a time, down to one link a page: the same links, in the same order.
  for (const limit of [1, 2, 3]) {
    const paged = await allPages({ itemIds: everything, among: true }, limit)
    expect(paged.links).toEqual(expected)
    expect(paged.pages).toBe(Math.ceil(expected.length / limit))
  }
  // Only the links whose both ends were asked for.
  expect((await allPages({ itemIds: [docs.a, docs.b], among: true }, 2)).links).toEqual(
    sorted([link("a", "a"), link("a", "b", "mention"), link("a", "b")]),
  )
  // Asking for the hidden doc alone answers as for a missing one.
  expect((await allPages({ itemIds: [docs.secret], among: true }, 10)).links).toEqual([])
})

test("references.page from or to the items asked reaches the other readable ends only", async () => {
  const paged = await allPages({ itemIds: [docs.a] }, 1)
  expect(paged.links).toEqual(
    sorted([link("a", "a"), link("a", "b", "mention"), link("a", "b"), link("c", "a")]),
  )
  expect((await allPages({ itemIds: [docs.c] }, 10)).links).toEqual(
    sorted([link("b", "c"), link("c", "a")]),
  )
})

test("references.page refuses what it cannot answer", async () => {
  expect((await call("/references", { itemIds: [docs.a], limit: 50_001 })).error).toContain(
    "limit is 1 to 50000",
  )
  expect((await call("/references", { itemIds: [docs.a], after: "nonsense" })).error).toContain(
    "after is not a cursor",
  )
  expect((await call("/references", { itemIds: [docs.a], among: "yes" })).error).toContain(
    "among is true or false",
  )
})

test("items.list and items.describe page through readable items only", async () => {
  const seen: Array<string> = []
  let after: string | null = null
  do {
    const answer = await call("/list", { types: ["doc"], after, limit: 2 })
    const page = answer.ok as { items: ReadonlyArray<{ id: string }>; next: string | null }
    seen.push(...page.items.map((item) => item.id))
    after = page.next
  } while (after !== null)
  expect(seen.toSorted()).toEqual([docs.a, docs.b, docs.c].toSorted())

  const described = (await call("/describe", { ids: [docs.a, docs.secret] })).ok as ReadonlyArray<{
    id: string
    href: string | null
  }>
  expect(described.map((item) => item.id)).toEqual([docs.a])
  expect(described[0]?.href).toContain(docs.a)
})
