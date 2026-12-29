/**
 * The component developer guide (`docs/components`) stays true: its example is built, installed
 * and run on a real server; every code block marked `<!-- file: … -->` is that file as it is; the
 * manifest page names every manifest field, the server API page every `ServerHost` member and the
 * testing page every test host helper, as the SDK's types declare them; and every error the
 * troubleshooting page quotes is still written by the server's code.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { BUNDLED_WEB_CORE, SHARED_MODULES } from "@audit/component-sdk/shared"
import { startTestServer, type TestServer } from "@audit/component-sdk/testing/server"
import { Glob } from "bun"
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"

const root = join(import.meta.dir, "../../..")
const guide = join(root, "docs/components")
const example = join(guide, "example")
const page = (name: string) => readFile(join(guide, name), "utf8")

/** The member names of `interface <name> … {` in a source file, one level deep. */
const members = async (file: string, name: string) => {
  const source = await readFile(join(root, file), "utf8")
  const start = source.indexOf(`export interface ${name} `)
  expect(start).toBeGreaterThan(-1)
  const body = source.slice(source.indexOf("{", start) + 1, source.indexOf("\n}\n", start))
  return [...body.matchAll(/^ {2}readonly (\w+)/gm)].map((match) => match[1]!)
}

let server: TestServer

beforeAll(async () => {
  server = await startTestServer({ components: [example] })
}, 120_000)

afterAll(() => server?.stop())

test("the example installs, runs and reads its setting on a real server", async () => {
  const { cookie } = await server.addMember("Mia")
  const greet = async () =>
    (await server.fetch("GET", "/api/components/hello/greeting", cookie)).json()
  expect(await greet()).toEqual({ text: "Hello, Mia!", visits: 1 })
  const changed = await server.fetch(
    "PUT",
    "/api/component-settings/hello/workspace",
    server.ownerCookie,
    { values: { greeting: "Welcome" } },
  )
  expect(changed.status).toBe(200)
  expect(await greet()).toEqual({ text: "Welcome, Mia!", visits: 2 })
})

test("every code block marked with a file is that file", async () => {
  let checked = 0
  for (const name of await readdir(guide)) {
    if (!name.endsWith(".md")) continue
    const text = await page(name)
    for (const match of text.matchAll(/<!-- file: (\S+) -->\n\s*```\w*\n([\s\S]*?)```/g)) {
      const file = await readFile(join(guide, match[1]!), "utf8")
      expect({ page: name, file: match[1], text: match[2] }).toEqual({
        page: name,
        file: match[1],
        text: file,
      })
      checked++
    }
  }
  expect(checked).toBeGreaterThanOrEqual(4)
})

test("the manifest page names every field of the manifest", async () => {
  const text = await page("manifest.md")
  const fields = [
    ...(await members("packages/component-sdk/src/manifest.ts", "ComponentManifest")),
    ...(await members("packages/component-sdk/src/manifest.ts", "ComponentContributions")),
  ]
  expect(fields.length).toBeGreaterThan(30)
  expect(fields.filter((field) => !text.includes(`\`${field}\``))).toEqual([])
})

test("the web API page names every place and every member of the context", async () => {
  const text = await page("web-api.md")
  const names = [
    ...(await members("packages/component-sdk/src/web.ts", "ComponentWeb")),
    ...(await members("packages/component-sdk/src/web.ts", "WebContext")),
  ]
  expect(names.length).toBeGreaterThan(25)
  expect(names.filter((name) => !text.includes(`\`${name}\``))).toEqual([])
})

test("the web API page lists every module a component shares with the app or carries itself", async () => {
  const text = await page("web-api.md")
  const listed = [
    ...SHARED_MODULES.filter((spec) => !spec.startsWith("@audit/kit/")),
    ...BUNDLED_WEB_CORE,
  ]
  expect(listed.filter((spec) => !text.includes(`\`${spec}\``))).toEqual([])
})

test("the server API page names every member of ServerHost", async () => {
  const text = await page("server-api.md")
  const host = await members("packages/component-sdk/src/server.ts", "ServerHost")
  expect(host.length).toBeGreaterThan(30)
  expect(host.filter((member) => !text.includes(`host.${member}`))).toEqual([])
})

test("the testing page names every test host helper", async () => {
  const text = await page("testing.md")
  const helpers = await members("packages/component-sdk/src/testing.ts", "TestHost")
  expect(helpers.filter((helper) => !text.includes(`host.${helper}`))).toEqual([])
})

test("every error the troubleshooting page quotes is still the server's text", async () => {
  let source = ""
  for (const pattern of ["packages/*/src/**/*.ts", "apps/server/src/**/*.ts"]) {
    for await (const file of new Glob(pattern).scan({ cwd: root })) {
      source += await readFile(join(root, file), "utf8")
    }
  }
  const quoted = [...(await page("troubleshooting.md")).matchAll(/^### `(.+)`$/gm)].map(
    (match) => match[1]!,
  )
  expect(quoted.length).toBeGreaterThan(10)
  const missing = quoted.filter((text) =>
    text
      .split("…")
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
      .some((part) => !source.includes(part)),
  )
  expect(missing).toEqual([])
})
