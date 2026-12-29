import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createDoc, setDocRestricted } from "@audit/application/docs/commands"
import { saveDocContent } from "@audit/application/docs/content"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { DocId, EntityId } from "@audit/domain/ids"
import type { JsonNode } from "@audit/editor/json"
import { jsonToState } from "@audit/editor/ydoc"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, PASSWORD, runAs, setupWorkspace, type Person } from "@audit/testkit/fixtures"
import { type RunningServer, startServer } from "../src/main.ts"

// `GET /api/docs/:docId/text` is what a doc page draws before its live copy: it must hide what the
// reader may not see, as the export does.
const SECRET = "Layoffs plan"

let db: TestDatabase
let running: RunningServer
let origin: string
let owner: Person
let ana: Person
let anaCookie: string
let ownerCookie: string
let secret: DocId
let notes: DocId
let plan: DocId

const freePort = (): number => {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = probe.port ?? 0
  probe.stop(true)
  return port
}

const signIn = async (email: string) => {
  const response = await fetch(`${origin}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ email, password: PASSWORD }),
  })
  expect(response.status).toBe(200)
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ")
}

const textOf = (docId: DocId, cookie: string) =>
  fetch(`${origin}/api/docs/${docId}/text`, { headers: { cookie, origin } })

const paragraph = (...content: ReadonlyArray<JsonNode>): JsonNode => ({
  type: "doc",
  content: [{ type: "paragraph", content: [...content] }],
})

const newDoc = (title: string, content: JsonNode) =>
  runAs(
    db,
    owner.actor,
  )(createDoc.execute({ parentId: WORKSPACE_SPACE_ID as EntityId, title })).then(async (doc) => {
    await runAs(
      db,
      owner.actor,
    )(saveDocContent.execute({ docId: doc.id as DocId, ydocState: jsonToState(content) }))
    return doc.id as DocId
  })

beforeAll(async () => {
  db = await makeTestDatabase()
  const port = freePort()
  origin = `http://localhost:${port}`
  running = await startServer({ ...db.config, port, url: new URL(origin) })
  owner = await setupWorkspace(db)
  ana = await addPerson(db, owner, "Ana", "member")
  secret = await newDoc(SECRET, paragraph({ type: "text", text: "Budget cuts" }))
  await runAs(db, owner.actor)(setDocRestricted.execute({ docId: secret, restricted: true }))
  notes = await newDoc(
    "Notes",
    paragraph(
      { type: "text", text: "quartz " },
      {
        type: "wikilink",
        attrs: { targetType: "doc", targetId: secret, anchor: null, alias: null, title: SECRET },
      },
      { type: "text", text: " and " },
      { type: "mention", attrs: { id: secret, type: "doc", label: SECRET } },
    ),
  )
  plan = await newDoc("Plan", paragraph({ type: "text", text: "Hiring freeze until March" }))
  ownerCookie = await signIn(owner.email)
  anaCookie = await signIn(ana.email)
}, 120_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
})

describe("a doc's saved text", () => {
  test("keeps the titles of targets the reader may not see masked", async () => {
    const response = await textOf(notes, anaCookie)
    expect(response.status).toBe(200)
    const body = await response.text()
    expect(body).toContain("quartz")
    expect(body).toContain("Restricted item")
    expect(body).not.toContain(SECRET)
    const byOwner = await (await textOf(notes, ownerCookie)).text()
    expect(byOwner).toContain(SECRET)
  })

  test("gives a reader who lost access nothing of the text", async () => {
    const before = await textOf(plan, anaCookie)
    expect(before.status).toBe(200)
    expect(await before.text()).toContain("Hiring freeze")
    await runAs(db, owner.actor)(setDocRestricted.execute({ docId: plan, restricted: true }))
    const after = await textOf(plan, anaCookie)
    expect(after.ok).toBe(false)
    expect(await after.text()).not.toContain("Hiring freeze")
    const hidden = await textOf(secret, anaCookie)
    expect(hidden.ok).toBe(false)
    expect(await hidden.text()).not.toContain("Budget cuts")
  })
})
