import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { createProject } from "@audit/application/projects/commands"
import { addPerson, PASSWORD, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import { type RunningServer, startServer } from "../src/main.ts"

/** A 1×1 transparent PNG. */
const PNG = Uint8Array.fromBase64(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
)

let db: TestDatabase
let running: RunningServer
let origin: string
let ownerCookie: string
let memberCookie: string
let projectId: string

const freePort = (): number => {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = probe.port ?? 0
  probe.stop(true)
  return port
}

const signIn = async (email: string): Promise<string> => {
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

const uploadLogo = async (): Promise<string> => {
  const form = new FormData()
  form.set("file", new File([PNG], "logo.png", { type: "image/png" }))
  const response = await fetch(`${origin}/api/admin/branding/logo`, {
    method: "POST",
    headers: { cookie: ownerCookie, origin },
    body: form,
  })
  expect(response.status).toBe(200)
  const body = (await response.json()) as { url: string }
  return body.url
}

const download = (url: string, cookie: string) =>
  fetch(`${origin}${url}`, { headers: { cookie, origin } })

beforeAll(async () => {
  db = await makeTestDatabase()
  const port = freePort()
  origin = `http://localhost:${port}`
  running = await startServer({ ...db.config, port, url: new URL(origin) })
  const owner = await setupWorkspace(db)
  const member = await addPerson(db, owner, "Logo Member", "member")
  ownerCookie = await signIn(owner.email)
  memberCookie = await signIn(member.email)
  const project = await runAs(
    db,
    owner.actor,
  )(createProject.execute({ name: "Logo", visibility: "workspace" }))
  projectId = project.id
}, 60_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
})

describe("workspace logo", () => {
  test("the uploaded logo downloads for the owner and for a member", async () => {
    const url = await uploadLogo()
    for (const cookie of [ownerCookie, memberCookie]) {
      const response = await download(url, cookie)
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toBe("image/png")
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG)
    }
  })

  test("a replaced logo is no longer readable by members", async () => {
    const previous = await uploadLogo()
    const current = await uploadLogo()
    expect((await download(previous, memberCookie)).status).toBe(404)
    expect((await download(current, memberCookie)).status).toBe(200)
  })
})

describe("the logo signed out", () => {
  test("the current logo downloads without a session, asked again every time", async () => {
    const url = await uploadLogo()
    const response = await fetch(`${origin}${url}`)
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("image/png")
    expect(response.headers.get("x-content-type-options")).toBe("nosniff")
    expect(response.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'")
    expect(response.headers.get("cache-control")).toBe("no-cache")
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG)
    const status = (await (await fetch(`${origin}/api/setup`)).json()) as {
      logoFileId?: string
    }
    expect(url).toBe(`/files/${status.logoFileId}`)
  })

  test("a former logo and any other file answer as for everyone signed out", async () => {
    const previous = await uploadLogo()
    await uploadLogo()
    const form = new FormData()
    form.set("file", new File(["hello"], "note.txt", { type: "text/plain" }))
    const attached = await fetch(`${origin}/api/files?parentId=${projectId}`, {
      method: "POST",
      headers: { cookie: ownerCookie, origin },
      body: form,
    })
    expect(attached.status).toBe(201)
    const other = ((await attached.json()) as { url: string }).url
    expect((await download(other, ownerCookie)).status).toBe(200)
    const missing = "/files/00000000-0000-7000-8000-000000000000"
    const answers = await Promise.all(
      [previous, other, missing].map(async (url) => {
        const response = await fetch(`${origin}${url}`)
        return { status: response.status, body: await response.text() }
      }),
    )
    for (const answer of answers) expect(answer).toEqual(answers[2]!)
    expect(answers[2]!.status).toBe(401)
  })

  test("an SVG, which could carry a script, is refused as a logo", async () => {
    const form = new FormData()
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    form.set("file", new File([svg], "logo.svg", { type: "image/svg+xml" }))
    const response = await fetch(`${origin}/api/admin/branding/logo`, {
      method: "POST",
      headers: { cookie: ownerCookie, origin },
      body: form,
    })
    expect(response.status).toBe(422)
  })
})

test("an SVG with a script is served sandboxed, never as a page", async () => {
  const form = new FormData()
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
  form.set("file", new File([svg], "drawing.svg", { type: "image/svg+xml" }))
  const attached = await fetch(`${origin}/api/files?parentId=${projectId}`, {
    method: "POST",
    headers: { cookie: ownerCookie, origin },
    body: form,
  })
  expect(attached.status).toBe(201)
  const response = await download(((await attached.json()) as { url: string }).url, ownerCookie)
  expect(response.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'")
  expect(response.headers.get("x-content-type-options")).toBe("nosniff")
})
