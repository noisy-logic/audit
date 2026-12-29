/**
 * Uploading a component package when the server allows it (`COMPONENT_UPLOADS=true`): a good
 * package installs, and a hostile or oversized one is refused before anything is stored.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { setupWorkspace } from "@audit/testkit/fixtures"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { crc32 } from "node:zlib"
import { type RunningServer, startServer } from "../src/main.ts"
import { buildProbe, freePort, proofHeader, signIn } from "./component-helpers.ts"

let db: TestDatabase
let running: RunningServer
let origin: string
let cookie: string

beforeAll(async () => {
  db = await makeTestDatabase()
  const port = freePort()
  origin = `http://localhost:${port}`
  running = await startServer(
    { ...db.config, port, url: new URL(origin), componentUploads: true },
    { gracefulStopMs: 500 },
  )
  cookie = await signIn(origin, (await setupWorkspace(db)).email)
}, 60_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
})

/**
 * Uploads with a fresh proof, or with `proof` when given (an empty one sends none), and the
 * `consent` the owner gave after inspecting it, if any.
 */
const upload = async (
  bytes: Uint8Array,
  proof?: Record<string, string>,
  consent?: { readonly sha256: string; readonly permissions: ReadonlyArray<string> },
) => {
  const form = new FormData()
  form.set("file", new File([bytes], "package.zip"))
  if (consent !== undefined) {
    form.set("sha256", consent.sha256)
    form.set("permissions", consent.permissions.join(","))
  }
  return fetch(`${origin}/api/admin/components/upload`, {
    method: "POST",
    headers: { cookie, origin, ...(proof ?? (await proofHeader(origin, cookie))) },
    body: form,
  })
}

interface Inspected {
  readonly manifest: { readonly id: string; readonly version: string }
  readonly sha256: string
  readonly permissions: ReadonlyArray<{
    readonly permission: string
    readonly title: Record<string, string>
    readonly description: Record<string, string>
  }>
  readonly installed: { readonly version: string } | null
  readonly added: ReadonlyArray<string>
  readonly enforcement: Record<string, string>
}

const inspect = async (bytes: Uint8Array): Promise<Inspected> => {
  const form = new FormData()
  form.set("file", new File([bytes], "package.zip"))
  const response = await fetch(`${origin}/api/admin/components/upload/inspect`, {
    method: "POST",
    headers: { cookie, origin },
    body: form,
  })
  expect(response.status).toBe(200)
  return (await response.json()) as Inspected
}

const accepted = (inspected: Inspected) => ({
  sha256: inspected.sha256,
  permissions: inspected.permissions.map((entry) => entry.permission),
})

/** A stored zip of `names`, each holding one byte, written by hand. */
const zipOf = (names: ReadonlyArray<string>): Uint8Array => {
  const encoder = new TextEncoder()
  const parts: Array<Uint8Array> = []
  const central: Array<Uint8Array> = []
  let offset = 0
  for (const entry of names) {
    const name = encoder.encode(entry)
    const data = encoder.encode("x")
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(6, 0x0800, true)
    local.setUint32(14, crc32(data), true)
    local.setUint32(18, 1, true)
    local.setUint32(22, 1, true)
    local.setUint16(26, name.byteLength, true)
    const header = new DataView(new ArrayBuffer(46))
    header.setUint32(0, 0x02014b50, true)
    header.setUint16(8, 0x0800, true)
    header.setUint32(16, crc32(data), true)
    header.setUint32(20, 1, true)
    header.setUint32(24, 1, true)
    header.setUint16(28, name.byteLength, true)
    header.setUint32(42, offset, true)
    parts.push(new Uint8Array(local.buffer), name, data)
    central.push(new Uint8Array(header.buffer), name)
    offset += 31 + name.byteLength
  }
  const size = central.reduce((sum, part) => sum + part.byteLength, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, names.length, true)
  end.setUint16(10, names.length, true)
  end.setUint32(12, size, true)
  end.setUint32(16, offset, true)
  return new Uint8Array(Buffer.concat([...parts, ...central, new Uint8Array(end.buffer)]))
}

test("a path traversal in an uploaded package is refused", async () => {
  const response = await upload(zipOf(["audit-component.json", "../../outside.js"]))
  expect(response.status).toBe(422)
  expect(((await response.json()) as { message: string }).message).toContain("unsafe path")
})

test("an upload over 25 MB is refused while it streams in", async () => {
  const response = await upload(new Uint8Array(26 * 1024 * 1024))
  expect(response.status).toBe(422)
  expect(((await response.json()) as { message: string }).message).toBe(
    "The package is larger than 25 MB",
  )
})

test("a good package uploads and runs, after the owner reviewed it and confirmed it is them", async () => {
  const out = await mkdtemp(join(tmpdir(), "audit-upload-"))
  const bytes = await Bun.file(join(out, await buildProbe(out))).bytes()
  const inspected = await inspect(bytes)
  expect(inspected).toMatchObject({ manifest: { id: "probe", version: "1.0.0" }, installed: null })
  expect(inspected.sha256).toBe(new Bun.CryptoHasher("sha256").update(bytes).digest("hex"))
  // Each permission explained in every language, and how they are enforced.
  const network = inspected.permissions.find((entry) => entry.permission === "network")
  expect(network?.title).toMatchObject({
    en: "Contact other servers",
    es: expect.any(String),
    "pt-BR": expect.any(String),
  })
  expect(network?.title.es).not.toBe(network?.title.en)
  expect(network?.description["pt-BR"]).not.toBe(network?.description.en)
  expect(inspected.enforcement.en).toContain("checked by the host API, not a sandbox")

  expect((await upload(bytes, {}, accepted(inspected))).status).toBe(403)
  expect((await upload(bytes, { "reauth-proof": "a guess" }, accepted(inspected))).status).toBe(403)
  // Not without the hash it reviewed, nor with a permission it did not accept; neither refusal
  // uses up the owner's proof.
  const proof = await proofHeader(origin, cookie)
  const unreviewed = await upload(bytes, proof)
  expect(unreviewed.status).toBe(422)
  expect(await unreviewed.text()).toContain("not the package you reviewed")
  const partly = await upload(bytes, proof, {
    sha256: inspected.sha256,
    permissions: accepted(inspected).permissions.filter((name) => name !== "network"),
  })
  expect(partly.status).toBe(422)
  expect(await partly.text()).toContain("did not accept: network")
  // The bundled calendar, assistant and graph only, adopted at start.
  const [none] = await db.superuser`
    select count(*)::int as n from public.components
    where id not in ('calendar', 'assistant', 'graph')`
  expect(none.n).toBe(0)

  const response = await upload(bytes, proof, accepted(inspected))
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({
    id: "probe",
    source: "upload",
    active: true,
    adoptedAt: null,
    permissions: expect.arrayContaining([
      expect.objectContaining({ permission: "network", title: network?.title }),
    ]),
  })
  const me = await fetch(`${origin}/api/components/probe/info`, { headers: { cookie } })
  expect(await me.json()).toMatchObject({ version: "1.0.0" })
  const [entry] = await db.superuser`
    select meta from trail_events where action = 'component.installed'`
  expect(entry.meta.details.permissions).toEqual(accepted(inspected).permissions)
})

test("an update that asks for more waits for the owner, and the old version keeps running", async () => {
  const out = await mkdtemp(join(tmpdir(), "audit-upload-"))
  const bytes = await Bun.file(
    join(
      out,
      await buildProbe(out, {
        manifest: {
          version: "1.1.0",
          permissions: [
            "members.read",
            "content.read",
            "network",
            "secrets",
            "notifications",
            "assistant",
          ],
        },
      }),
    ),
  ).bytes()
  const inspected = await inspect(bytes)
  expect(inspected.installed).toMatchObject({ version: "1.0.0" })
  expect(inspected.added).toEqual(["assistant"])

  const before = accepted(inspected).permissions.filter((name) => name !== "assistant")
  const waiting = await upload(bytes, undefined, { sha256: inspected.sha256, permissions: before })
  expect(waiting.status).toBe(422)
  expect(await waiting.text()).toContain("Version 1.0.0 keeps running until you accept them")
  const still = await fetch(`${origin}/api/components/probe/info`, { headers: { cookie } })
  expect(await still.json()).toMatchObject({ version: "1.0.0" })

  expect((await upload(bytes, undefined, accepted(inspected))).status).toBe(200)
  const now = await fetch(`${origin}/api/components/probe/info`, { headers: { cookie } })
  expect(await now.json()).toMatchObject({ version: "1.1.0" })
  const [entry] = await db.superuser`
    select meta from trail_events where action = 'component.updated'`
  expect(entry.meta.details).toMatchObject({ added: ["assistant"], from: "1.0.0", to: "1.1.0" })
  expect(entry.meta.details.permissions).toContain("assistant")
})
