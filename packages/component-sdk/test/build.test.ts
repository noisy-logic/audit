import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildStylesheet, bundle, scopeStylesheet } from "../src/build.ts"

let dir: string

const source = async (name: string, text: string) => {
  const path = join(dir, "src", name)
  await writeFile(path, text)
  return path
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "component-build-"))
  await mkdir(join(dir, "src"))
})

afterAll(() => rm(dir, { recursive: true, force: true }))

describe("a web bundle", () => {
  test("is one browser module with its imports bundled, and parts loaded with import() beside it", async () => {
    await source("format.ts", `export const shout = (text: string) => text.toUpperCase() + "!"`)
    await source("later.ts", `export const later = () => "loaded on demand"`)
    const entry = await source(
      "web.ts",
      `import { shout } from "./format.ts"
       export default { greet: () => shout("hello"), later: () => import("./later.ts") }`,
    )
    const [web, ...chunks] = await bundle(entry, "browser")
    const code = new TextDecoder().decode(web?.content)
    expect(web?.path).toBe("web.js")
    expect(code).toContain("toUpperCase")
    expect(chunks.map((chunk) => chunk.path)).toEqual([expect.stringMatching(/^chunks\/.+\.js$/)])
    expect(code).toContain(`./${chunks[0]?.path}`)
  })
})

/** A component of its own in a new folder: `files` under `src/` (and `../` beside it). */
const component = async (files: Readonly<Record<string, string>>) => {
  const root = join(dir, crypto.randomUUID())
  await mkdir(join(root, "src"), { recursive: true })
  for (const [name, text] of Object.entries(files)) await writeFile(join(root, "src", name), text)
  return join(root, "src", "web.ts")
}

const LAZY_ENTRY = `export default { later: () => import("./later.ts") }`
const startsWorker = (address: string) =>
  `export const start = () => new Worker(new URL(${JSON.stringify(address)}, import.meta.url), { type: "module" })`

describe("a web worker", () => {
  test("is bundled on its own beside the chunk that starts it, which names its built file", async () => {
    const entry = await component({
      "web.ts": LAZY_ENTRY,
      "later.ts": startsWorker("./count.worker.ts"),
      "count.worker.ts": `import { twice } from "./twice.ts"\nself.postMessage(twice(21))`,
      "twice.ts": `export const twice = (n: number) => n * 2`,
    })
    const files = await bundle(entry, "browser")
    const worker = files.find((file) => /^chunks\/count\.worker-[0-9a-f]{8}\.js$/.test(file.path))
    expect(worker).toBeDefined()
    // The worker holds what it imports: it loads alone, from the component's own folder.
    expect(new TextDecoder().decode(worker!.content)).toContain("postMessage")
    const starter = files
      .filter((file) => file.path.startsWith("chunks/") && file !== worker)
      .map((file) => new TextDecoder().decode(file.content))
      .find((code) => code.includes("new Worker"))
    // A relative address: the worker comes from where the component's code comes from.
    expect(starter).toContain(`new URL("./${worker!.path.slice("chunks/".length)}"`)
    expect(starter).not.toContain(".worker.ts")
  })

  test("started from the entry module fails the build", async () => {
    const entry = await component({
      "web.ts": `${startsWorker("./count.worker.ts")}\nexport default {}`,
      "count.worker.ts": `self.postMessage(1)`,
    })
    await expect(bundle(entry, "browser")).rejects.toThrow(/started from the entry module/)
  })

  test("outside the component's sources fails the build", async () => {
    const entry = await component({
      "web.ts": LAZY_ENTRY,
      "later.ts": startsWorker("../outside.worker.ts"),
    })
    await writeFile(join(entry, "../../outside.worker.ts"), `self.postMessage(1)`)
    await expect(bundle(entry, "browser")).rejects.toThrow(/not among the component's sources/)
  })

  test("that does not exist fails the build", async () => {
    const entry = await component({
      "web.ts": LAZY_ENTRY,
      "later.ts": startsWorker("./missing.worker.ts"),
    })
    await expect(bundle(entry, "browser")).rejects.toThrow(/does not exist/)
  })

  test("is held to the imports a component may make", async () => {
    const entry = await component({
      "web.ts": LAZY_ENTRY,
      "later.ts": startsWorker("./count.worker.ts"),
      "count.worker.ts": `import "@audit/kit/nothing"\nself.postMessage(1)`,
    })
    await expect(bundle(entry, "browser")).rejects.toThrow(/not a module of the kit/)
  })
})

describe("a component stylesheet", () => {
  test("has its x: classes, scoped to the component in a later layer", async () => {
    await source("page.ts", `export const a = "x:flex x:md:p-4 flex"`)
    const css = new TextDecoder().decode(
      await buildStylesheet(
        dir,
        "probe",
        ".own { color: red }\n@keyframes probe-pulse { to { opacity: 0 } }",
      ),
    )
    const scope = css.indexOf('@scope ([data-audit-component="probe"])')
    expect(css.indexOf("@layer audit-components")).toBeLessThan(scope)
    expect(css).toContain(".x\\:flex")
    expect(css).toContain(".x\\:md\\:p-4")
    expect(css.indexOf(".own")).toBeGreaterThan(scope)
    // Unprefixed classes are the app's; the component does not generate them again.
    expect(css).not.toMatch(/(^|\s)\.flex\s*\{/)
    expect(css).not.toContain(":root")
    expect(css.indexOf("@keyframes probe-pulse")).toBeLessThan(scope)
  })

  test("keeps rules whose text holds braces whole", () => {
    const css = scopeStylesheet('.a::after { content: "}" }\n/* { */\n.b { color: red }', "t")
    expect(css).toBe(
      [
        "@layer audit-components {",
        '@scope ([data-audit-component="t"]) {',
        '.a::after { content: "}" }',
        ".b { color: red }",
        "}",
        "}",
      ].join("\n"),
    )
  })
})
