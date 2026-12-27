import { expect, test } from "bun:test"
import { Schema } from "effect"
import { ComponentManifest } from "../src/components/manifest.ts"

const manifest = (permissions: ReadonlyArray<string>) => ({
  manifestVersion: 2,
  id: "scribe",
  name: "Scribe",
  version: "1.0.0",
  description: { en: "Keeps notes." },
  engines: { audit: ">=2.0.0 <4" },
  permissions,
  contributes: { events: { subscribe: [{ type: "ItemsIndexed", durable: true }] } },
})

test("hearing what is indexed anywhere needs content.read_all, which the owner sees at install", () => {
  const decode = Schema.decodeUnknownExit(ComponentManifest)
  expect(decode(manifest(["content.read"]))._tag).toBe("Failure")
  expect(decode(manifest(["content.read", "content.read_all"]))._tag).toBe("Success")
})
