/**
 * Component packages are refused before anything is stored or unpacked when they could escape
 * their folder, hide a link, exceed the size limits, carry a manifest the server does not accept,
 * or need another audit version.
 */
import { describe, expect, test } from "bun:test"
import { inspectPackage } from "@audit/application/components/package"
import { ZipArchive, type ZipFile } from "@audit/application/shared/zip"
import { zipArchiveLayer } from "@audit/infrastructure/zip"
import { Effect, Stream } from "effect"
import { crc32 } from "node:zlib"

const manifest = {
  manifestVersion: 2,
  id: "probe",
  name: "Probe",
  version: "1.0.0",
  description: "A test component",
  engines: { audit: ">=2.0.0 <3" },
  server: "server.js",
  migrations: "migrations",
  permissions: [],
}

const text = (value: string) => new TextEncoder().encode(value)

const zipOf = (files: ReadonlyArray<ZipFile>) =>
  Effect.gen(function* () {
    const archive = yield* ZipArchive
    const chunks = yield* Stream.runCollect(archive.write(Stream.fromIterable(files)))
    return new Blob(chunks)
  }).pipe(Effect.provide(zipArchiveLayer), Effect.runPromise)

const packageOf = (extra: ReadonlyArray<ZipFile> = [], overrides: Record<string, unknown> = {}) =>
  zipOf([
    {
      path: "audit-component.json",
      content: text(JSON.stringify({ ...manifest, ...overrides })),
      compress: true,
    },
    { path: "server.js", content: text("export default {}"), compress: true },
    { path: "migrations/0002_more.sql", content: text("select 2;"), compress: true },
    { path: "migrations/0001_init.sql", content: text("select 1;"), compress: true },
    ...extra,
  ])

interface RawEntry {
  readonly name: string
  readonly data?: Uint8Array
  /** Unix mode, as the high half of the external attributes. */
  readonly mode?: number
  readonly flags?: number
}

/** A stored zip written by hand, for what the app's own writer never produces. */
const rawZip = (entries: ReadonlyArray<RawEntry>): Blob => {
  const parts: Array<Uint8Array> = []
  const central: Array<Uint8Array> = []
  let offset = 0
  for (const entry of entries) {
    const name = text(entry.name)
    const data = entry.data ?? text("x")
    const checksum = crc32(data)
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(4, 20, true)
    local.setUint16(6, 0x0800 | (entry.flags ?? 0), true)
    local.setUint32(14, checksum, true)
    local.setUint32(18, data.byteLength, true)
    local.setUint32(22, data.byteLength, true)
    local.setUint16(26, name.byteLength, true)
    const header = new DataView(new ArrayBuffer(46))
    header.setUint32(0, 0x02014b50, true)
    header.setUint16(4, (3 << 8) | 20, true)
    header.setUint16(6, 20, true)
    header.setUint16(8, 0x0800 | (entry.flags ?? 0), true)
    header.setUint32(16, checksum, true)
    header.setUint32(20, data.byteLength, true)
    header.setUint32(24, data.byteLength, true)
    header.setUint16(28, name.byteLength, true)
    header.setUint32(38, ((entry.mode ?? 0o100644) << 16) >>> 0, true)
    header.setUint32(42, offset, true)
    parts.push(new Uint8Array(local.buffer), name, data)
    central.push(new Uint8Array(header.buffer), name)
    offset += 30 + name.byteLength + data.byteLength
  }
  const size = central.reduce((sum, part) => sum + part.byteLength, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, entries.length, true)
  end.setUint16(10, entries.length, true)
  end.setUint32(12, size, true)
  end.setUint32(16, offset, true)
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)])
}

const validManifest = { name: "audit-component.json", data: text(JSON.stringify(manifest)) }

const inspect = (zip: Blob, version = "2.1.0") =>
  inspectPackage(zip, version).pipe(Effect.provide(zipArchiveLayer), Effect.runPromise)

const refusal = (zip: Blob, version = "2.1.0") =>
  inspectPackage(zip, version).pipe(
    Effect.flip,
    Effect.map((error) => error.message),
    Effect.provide(zipArchiveLayer),
    Effect.runPromise,
  )

describe("component packages", () => {
  test("a valid package gives its manifest, hash and migrations in name order", async () => {
    const zip = await packageOf()
    const inspected = await inspect(zip)
    expect(inspected.manifest).toMatchObject({ id: "probe", version: "1.0.0" })
    expect(inspected.sha256).toBe(
      new Bun.CryptoHasher("sha256").update(await zip.bytes()).digest("hex"),
    )
    expect(inspected.migrations.map((file) => file.name)).toEqual([
      "0001_init.sql",
      "0002_more.sql",
    ])
    expect(inspected.migrations[0]?.hash).toBe(
      new Bun.CryptoHasher("sha256").update("select 1;").digest("hex"),
    )
  })

  test("paths that could leave the package folder are refused", async () => {
    for (const name of [
      "../evil.js",
      "migrations/../../evil.sql",
      "/etc/passwd",
      "C:/evil.js",
      "a\\..\\b.js",
      "./x.js",
    ]) {
      expect(await refusal(rawZip([validManifest, { name: "server.js" }, { name }]))).toContain(
        "unsafe path",
      )
    }
  })

  test("symbolic links and encrypted entries are refused", async () => {
    expect(
      await refusal(
        rawZip([validManifest, { name: "server.js", mode: 0o120777, data: text("/etc/passwd") }]),
      ),
    ).toBe("The package contains a symbolic link: server.js")
    expect(await refusal(rawZip([validManifest, { name: "server.js", flags: 1 }]))).toBe(
      "The package contains an encrypted file: server.js",
    )
  })

  test("packages over 25 MB packed or 100 MB unpacked are refused", async () => {
    expect(await refusal(new Blob([new Uint8Array(25 * 1024 * 1024 + 1)]))).toBe(
      "The package is larger than 25 MB",
    )
    // Declared sizes are summed before anything is read: a zip bomb never inflates.
    const bomb = rawZip([validManifest, { name: "server.js" }])
    const bytes = new Uint8Array(await bomb.arrayBuffer())
    const view = new DataView(bytes.buffer)
    const directory = view.getUint32(bytes.byteLength - 6, true)
    // The second central header: its uncompressed size claims 101 MB.
    const second = directory + 46 + "audit-component.json".length
    view.setUint32(second + 24, 101 * 1024 * 1024, true)
    expect(await refusal(new Blob([bytes]))).toBe("The package unpacks to more than 100 MB")
  })

  test("a package without a manifest, or with one the server does not accept, is refused", async () => {
    expect(await refusal(rawZip([{ name: "server.js" }]))).toBe(
      "The package has no audit-component.json at its root",
    )
    expect(await refusal(rawZip([{ name: "audit-component.json", data: text("{ nope") }]))).toBe(
      "audit-component.json is not valid JSON",
    )
    const cases: ReadonlyArray<readonly [Record<string, unknown>, string]> = [
      [{ id: "Not_An_Id" }, "id"],
      [{ version: "one" }, "semantic version"],
      [{ engines: { audit: "whenever" } }, "semver range"],
      [{ csp: { "script-src": ["https://cdn.example"] } }, "script-src"],
      [{ csp: { "connect-src": ["https://*"] } }, "https://*"],
      [{ csp: { "img-src": ["http://plain.example"] } }, "http://plain.example"],
      [{ unknownKey: true }, "unknownKey"],
      [{ server: "missing.js" }, "lacks"],
      [{ manifestVersion: 1 }, "manifestVersion 1 is no longer supported"],
      [{ engines: { audit: ">=2.0.0" } }, "upper bound"],
      [{ provides: { "other.api": "1.0.0" } }, "not under its own id"],
      [{ implements: { "probe.tools": "^1.0.0" } }, "implements its own service probe.tools"],
      [
        {
          contributes: {
            permissions: [
              {
                name: "use",
                scope: "workspace",
                grantable: true,
                defaultRoles: ["owner"],
                title: "Use",
              },
            ],
            roles: [{ name: "user", title: "User", permissions: ["use", "admin"] }],
          },
        },
        "holds admin",
      ],
      [{ contributes: { hooks: ["message.beforeDelete"] } }, '["hooks"]'],
      [{ contributes: { events: { subscribe: [{ type: "NotAnEvent" }] } } }, "NotAnEvent"],
      [{ contributes: { aliases: [{ path: "/api/feed" }] } }, "alias /api/feed"],
      [{ contributes: { jobs: [{ name: "tick", schedule: "every day" }] } }, "cron"],
    ]
    for (const [overrides, expected] of cases) {
      const message = await refusal(await packageOf([], overrides))
      expect(message).toContain(expected)
    }
  })

  test("a package for another audit version is refused", async () => {
    const message = await refusal(await packageOf(), "3.0.0")
    expect(message).toBe("Probe 1.0.0 needs audit >=2.0.0 <3; this server is 3.0.0")
  })
})
