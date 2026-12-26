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
