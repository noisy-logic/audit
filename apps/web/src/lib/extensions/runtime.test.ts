import "../../../test/dom.ts"
import { describe, expect, test } from "bun:test"
import { sharedExportNames } from "@audit/component-sdk/build"
import { RUNTIME_KEY, SHARED_MODULES, type SharedModule } from "@audit/component-sdk/shared"
import type { ComponentRuntime } from "@audit/component-sdk/web"

const { loadSharedModules, publishRuntime } = await import("./runtime.ts")
const { componentLayout } = await import("../../components/extensions/layout.tsx")
const { useHost } = await import("../../components/extensions/host-context.tsx")

describe("the modules the app shares with components", () => {
  test("are exactly the ones the package builder shims", async () => {
    expect(Object.keys(await loadSharedModules()).toSorted()).toEqual(
      [...SHARED_MODULES].toSorted(),
    )
  })

  test.each([...SHARED_MODULES])("%s has every export a bundle can ask for", async (spec) => {
    const module = (await loadSharedModules())[spec as SharedModule]
    const missing = (await sharedExportNames(spec as SharedModule)).filter(
      (name) => !(name in module),
    )
    expect(missing).toEqual([])
  })

  test("are published with the host hook and page parts, React with its default export", async () => {
    // The real hook: the runtime is published once and other test files render components with it.
    await publishRuntime(useHost, componentLayout)
    const runtime = (globalThis as Record<string, unknown>)[RUNTIME_KEY] as ComponentRuntime
    expect(Object.keys(runtime.modules).toSorted()).toEqual([...SHARED_MODULES].toSorted())
    const react = runtime.modules["react"]
    expect(typeof react?.["useState"]).toBe("function")
    expect(react?.["default"]).toBeDefined()
    expect(typeof runtime.modules["react/jsx-runtime"]?.["jsx"]).toBe("function")
    // Published once per page: another test file may have published it first.
    expect(typeof runtime.useHost).toBe("function")
    expect(Object.keys(runtime.layout).toSorted()).toEqual(Object.keys(componentLayout).toSorted())
  })
})
