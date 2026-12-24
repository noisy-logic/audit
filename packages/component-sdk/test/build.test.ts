import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildStylesheet, bundle, scopeStylesheet } from "../src/build.ts"
import { RUNTIME_KEY } from "../src/shared.ts"

let dir: string

const source = async (name: string, text: string) => {
  const path = join(dir, "src", name)
  await writeFile(path, text)
  return path
}

/** Imports a built bundle as the browser would, with `modules` as the app's runtime. */
const load = async (code: Uint8Array, modules: Record<string, Record<string, unknown>>) => {
  const file = join(dir, `bundle-${crypto.randomUUID()}.js`)
  await writeFile(file, code)
  ;(globalThis as Record<string, unknown>)[RUNTIME_KEY] = { modules }
  try {
    return (await import(file)) as { default: unknown }
  } finally {
    delete (globalThis as Record<string, unknown>)[RUNTIME_KEY]
  }
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "component-build-"))
  await mkdir(join(dir, "src"))
})

afterAll(() => rm(dir, { recursive: true, force: true }))

describe("a web bundle", () => {
  test("takes React, its JSX runtime and the kit from the app, asking only for what it uses", async () => {
    const entry = await source(
      "shared.tsx",
      `import React, { useState } from "react"
       import * as Query from "@tanstack/react-query"
       import { Button } from "@audit/ui/button.tsx"
       export default { Page: () => { const [n] = useState(1); Query.useQueryClient; return <Button>{React.version}{n}</Button> } }`,
    )
    const [web] = await bundle(entry, "browser")
    const code = new TextDecoder().decode(web?.content)
    expect(code).not.toContain("react.production")
    expect(code).not.toContain("jsxDEV")
    for (const name of ["useState", "jsxs", "Button", "useQueryClient", "default"]) {
      expect(code).toContain(`"${name}"`)
    }
    // Exports it does not use are not asked for, so the app may drop them.
    expect(code).not.toContain('"useReducer"')
    expect(code).not.toContain('"buttonVariants"')
  })

  test("puts pages loaded with import() in chunks beside it, which load from the app too", async () => {
    await source(
      "lazy.tsx",
      `import { useId } from "react"\nexport const Lazy = () => <p id={useId()}>lazy</p>`,
    )
    const entry = await source(
      "split.tsx",
      `export default { load: () => import("./lazy.tsx").then((module) => module.Lazy) }`,
    )
    const [web, ...chunks] = await bundle(entry, "browser")
    expect(web?.path).toBe("split.js")
    expect(chunks.length).toBeGreaterThan(0)
    expect(chunks.every((chunk) => chunk.path.startsWith("chunks/"))).toBe(true)
    expect(new TextDecoder().decode(web?.content)).toContain("./chunks/")
    const code = chunks.map((chunk) => new TextDecoder().decode(chunk.content)).join("\n")
    expect(code).toContain('"useId"')
    expect(code).not.toContain("react.production")
  })

  test("refuses an app module the app does not share", async () => {
    const entry = await source(
      "client.tsx",
      `import { createRoot } from "react-dom/client"\nexport default { createRoot }`,
    )
    expect(bundle(entry, "browser")).rejects.toThrow(/react-dom\/client is not one of the modules/)
  })

  test("fails clearly when the app lacks a module or an export it uses", async () => {
    const entry = await source(
      "needs.tsx",
      `import { useOptimistic } from "react"\nexport default { useOptimistic }`,
    )
    const [web] = await bundle(entry, "browser")
    const code = web?.content ?? new Uint8Array()
    expect(load(code, {})).rejects.toThrow("This component needs the module react")
    expect(load(code, { react: { useState: () => 0 } })).rejects.toThrow(
      "This component needs useOptimistic from react",
    )
    const loaded = await load(code, { react: { useOptimistic: "it" } })
    expect(loaded.default).toEqual({ useOptimistic: "it" })
  })
})

describe("a component stylesheet", () => {
  test("has its x: classes with the kit's tokens, scoped to the component in a later layer", async () => {
    await source(
      "page.tsx",
      `export const a = <div className="x:flex x:bg-surface x:md:p-4 flex" />`,
    )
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
    expect(css).toContain("background-color: var(--surface)")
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
