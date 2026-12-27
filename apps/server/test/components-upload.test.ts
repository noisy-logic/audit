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

/** Uploads with a fresh proof, or with `proof` when given (an empty one sends none). */
const upload = async (bytes: Uint8Array, proof?: Record<string, string>) => {
  const form = new FormData()
  form.set("file", new File([bytes], "package.zip"))
  return fetch(`${origin}/api/admin/components/upload`, {
    method: "POST",
    headers: { cookie, origin, ...(proof ?? (await proofHeader(origin, cookie))) },
    body: form,
  })
}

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

test("a good package uploads and runs, after the owner confirmed it is them", async () => {
  const out = await mkdtemp(join(tmpdir(), "audit-upload-"))
  const bytes = await Bun.file(join(out, await buildProbe(out))).bytes()
  expect((await upload(bytes, {})).status).toBe(403)
  expect((await upload(bytes, { "reauth-proof": "a guess" })).status).toBe(403)
  const response = await upload(bytes)
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ id: "probe", source: "upload", active: true })
  const me = await fetch(`${origin}/api/components/probe/info`, { headers: { cookie } })
  expect(await me.json()).toMatchObject({ version: "1.0.0" })
})
