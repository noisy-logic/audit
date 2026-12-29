import "../../../web-core/test/dom.ts"
import { afterAll, beforeAll, expect, test } from "bun:test"
import * as kitStrings from "../../../kit/src/strings.tsx"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as solidJs from "solid-js"
import * as solidJsStore from "solid-js/store"
import * as solidJsWeb from "solid-js/web"
import { RUNTIME_KEY, type ComponentRuntime } from "../../src/shared.ts"
import { createTestContext } from "../../src/testing-web.ts"
import type { Slot } from "../../src/web.ts"
import { dependencies } from "../../package.json"

// The app's copies, as `apps/web` publishes them; web-core's language is not used here.
const modules: Readonly<Record<string, object>> = {
  "solid-js": solidJs,
  "solid-js/web": solidJsWeb,
  "solid-js/store": solidJsStore,
  "@audit/kit/strings": kitStrings,
  "@audit/web-core/i18n": {},
}

/** One component: reads a signal the app owns and a prop the host updates. */
const source = (name: string) => `
import { solid } from "@audit/component-sdk/web/solid"
import { createMemo } from "solid-js"

interface Props { readonly shared: () => number; readonly label: string }

const View = (props: Props) => {
  const doubled = createMemo(() => props.shared() * 2)
  return <p>${name}: {props.label} {doubled()}</p>
}

export default solid(View)
`

let dir: string
const loaded: Array<Slot<{ shared: () => number; label: string }>> = []

beforeAll(async () => {
  const runtime: ComponentRuntime = {
    load: (spec) => (spec in modules ? Promise.resolve(modules[spec] as never) : undefined),
    // The versions a bundle checks, as the app gives them.
    versions: {
      "solid-js": dependencies["solid-js"],
      "@tanstack/query-core": dependencies["@tanstack/query-core"],
    },
  }
  Object.defineProperty(globalThis, RUNTIME_KEY, { value: runtime, configurable: true })
  dir = await mkdtemp(join(tmpdir(), "audit-shared-solid-"))
  for (const name of ["one", "two"]) {
    await writeFile(join(dir, `${name}.tsx`), source(name))
    const out = join(dir, `${name}.js`)
    const child = Bun.spawn([
      process.execPath,
      join(import.meta.dir, "bundle-entry.ts"),
      join(dir, `${name}.tsx`),
      out,
    ])
    expect(await child.exited).toBe(0)
    // No copy of Solid inside: the shim reads the app's.
    expect(await Bun.file(out).text()).not.toContain("createRoot(")
    loaded.push(((await import(join(dir, `${name}.js`))) as { default: never }).default)
  }
}, 60_000)

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
  Reflect.deleteProperty(globalThis, RUNTIME_KEY)
})

test("two components built apart share the app's Solid and follow its signals and their props", () => {
  const [count, setCount] = solidJs.createSignal(1)
  const elements = loaded.map(() => document.createElement("div"))
  const mounted = loaded.map((slot, index) =>
    slot(elements[index]!, { shared: count, label: "x" }, createTestContext().context),
  )
  expect(elements.map((element) => element.textContent)).toEqual(["one: x 2", "two: x 2"])
  setCount(5)
  expect(elements.map((element) => element.textContent)).toEqual(["one: x 10", "two: x 10"])
  mounted[0]!.update?.({ shared: count, label: "y" })
  expect(elements.map((element) => element.textContent)).toEqual(["one: y 10", "two: x 10"])
  for (const slot of mounted) slot.unmount()
  setCount(6)
  expect(elements.map((element) => element.textContent)).toEqual(["", ""])
})

test("a bundle built for another minor of Solid refuses to load, saying why", async () => {
  const runtime = (globalThis as unknown as Record<string, ComponentRuntime>)[RUNTIME_KEY]!
  Object.defineProperty(globalThis, RUNTIME_KEY, {
    value: { ...runtime, versions: { ...runtime.versions, "solid-js": "1.8.0" } },
    configurable: true,
  })
  try {
    // Another URL: a module is evaluated once per URL.
    await writeFile(join(dir, "three.js"), await Bun.file(join(dir, "one.js")).bytes())
    await expect(import(join(dir, "three.js"))).rejects.toThrow(
      new RegExp(`built for solid-js ${dependencies["solid-js"]} and this app runs 1\\.8\\.0`),
    )
  } finally {
    Object.defineProperty(globalThis, RUNTIME_KEY, { value: runtime, configurable: true })
  }
})
