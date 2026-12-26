/**
 * The test host plays both sides of an extension point as the server does: the owner lists the
 * implementations other components gave it (fakes the test provides) and their calls reject once
 * one is withdrawn; an implementer's own implementation is reached with `implementation(ref)`;
 * both must be declared in the manifest.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import type { ComponentManifest } from "../src/manifest.ts"
import { extensionRef } from "../src/server.ts"
import { createTestHost, type TestHost } from "../src/testing.ts"

interface Greeter {
  readonly greet: (name: string) => Promise<string>
}

const greeters = extensionRef<Greeter>("hub.greeters")

const manifest = (fields: Partial<ComponentManifest>): ComponentManifest => ({
  manifestVersion: 2,
  id: "hub",
  name: "Hub",
  version: "1.0.0",
  description: "Greets",
  engines: { audit: "*" },
  permissions: [],
  ...fields,
})

let owner: TestHost
let implementer: TestHost

beforeAll(async () => {
  owner = await createTestHost({
    manifest: manifest({ provides: { "hub.greeters": "1.0.0" } }),
    database: false,
  })
  implementer = await createTestHost({
    manifest: manifest({ id: "polite", implements: { "hub.greeters": "^1.0.0" } }),
    database: false,
  })
})

afterAll(async () => {
  await owner.close()
  await implementer.close()
})

test("the owner lists what implements its extension point, until it is withdrawn", async () => {
  owner.provideImplementation(greeters, "polite", { greet: async (name) => `Hello, ${name}` })
  const [first] = owner.services.implementations(greeters)
  expect(first?.componentId).toBe("polite")
  expect(await first?.service.greet("Ana")).toBe("Hello, Ana")
  owner.withdrawImplementation("hub.greeters", "polite")
  expect(owner.services.implementations(greeters)).toEqual([])
  await expect(first?.service.greet("Ana") ?? Promise.resolve()).rejects.toMatchObject({
    code: "service_unavailable",
  })
})

test("an implementation and a listing must be declared", () => {
  implementer.services.implement(greeters, { greet: async (name) => `Hi ${name}` })
  expect(implementer.registered().implementations).toEqual(["hub.greeters"])
  expect(() => owner.services.implement(greeters, { greet: async () => "" })).toThrow(
    "not declared in implements",
  )
  expect(() => implementer.services.implementations(greeters)).toThrow("not declared in provides")
})

test("an implementer's own implementation is reachable for its tests", async () => {
  expect(await implementer.implementation(greeters).greet("Ben")).toBe("Hi Ben")
})
