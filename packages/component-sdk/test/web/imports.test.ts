/**
 * What a component's bundle gets for each module that keeps state, at module level or in the
 * document: the app's own copy (a shim that reads it), or a failed build naming what to use
 * instead. Nothing of the kind is bundled, so nothing keeps a second state silently.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BUNDLED_WEB_CORE, KIT_MODULES, refusedImport } from "../../src/shared.ts"

/** Modules the app shares: the toaster, the live region, the language, Solid and the kit. */
const SHARED = [
  "solid-js",
  "solid-js/web",
  "solid-js/store",
  "@audit/web-core/i18n",
  "@audit/web-core/toast",
  "@audit/web-core/announce",
  ...KIT_MODULES,
]

/** Each web-core module that keeps state, and the part of the refusal that says what instead. */
const REFUSED: ReadonlyArray<readonly [string, RegExp]> = [
  ["@audit/web-core/api", /context\.api/],
  ["@audit/web-core/preload", /context\.api/],
  ["@audit/web-core/query-client", /context\.queryClient/],
  ["@audit/web-core/queries", /context\.queryClient/],
  ["@audit/web-core/reauth", /context\.withProof/],
  ["@audit/web-core/writes", /Leave site/],
  ["@audit/web-core/connection", /context\.onRealtime/],
  ["@audit/web-core/realtime/connection", /context\.onRealtime/],
  ["@audit/web-core/realtime/cache", /context\.onRealtime/],
  ["@audit/web-core/realtime/position", /context\.onRealtime/],
  ["@audit/web-core/theme", /context\.theme/],
  ["@audit/web-core/entity-links", /context\.itemHref/],
  ["@audit/web-core/person-storage", /context\.user/],
  ["@audit/web-core/sign-out", /context\.user/],
  ["@audit/web-core/web-features", /manifest/],
  ["@audit/web-core/navigation", /manifest/],
  ["@audit/web-core/actions/entity", /manifest/],
  ["@audit/web-core/actions/projects", /manifest/],
  ["@audit/web-core/palette/commands", /manifest/],
  ["@audit/web-core/palette/store", /manifest/],
  ["@audit/web-core/shortcuts/keys", /manifest/],
  ["@audit/web-core/shortcuts/help-store", /manifest/],
  ["@audit/web-core/inbox", /manifest/],
  ["@audit/web-core/extensions/known", /manifest/],
  ["@audit/web-core/extensions/realtime", /manifest/],
  ["@audit/web-core/extensions/slash-commands", /manifest/],
  ["@audit/web-core/tasks/queries", /manifest/],
  ["@audit/web-core/docs/workspace-layout", /manifest/],
  ...[
    "sidebar",
    "panel-layout",
    "board/collapsed",
    "board/delete-later",
    "board/mutations",
    "chat/composer",
    "chat/drafts",
    "chat/model",
    "docs/explorer-state",
    "docs/focus",
    "docs/live-docs",
    "docs/pane-commands",
    "docs/queries",
    "docs/quick-switcher",
    "docs/tabs",
    "docs/tree",
    "docs/unsynced-docs",
    "docs/vault-export",
    "editor/folding",
    "editor/live-preview",
    "editor/math",
    "editor/mermaid",
  ].map((path) => [`@audit/web-core/${path}`, /what `context` gives/] as const),
  ["@kobalte/core/dialog", /@audit\/kit\/dialog.*Escape, focus and the scroll lock/],
  ["@tanstack/solid-router", /context\.navigate/],
  ["solid-js/h", /not one of the modules the app shares/],
  ["@audit/kit/kit.css", /the app's stylesheet has the kit's styles/],
]

interface Result {
  readonly spec: string
  readonly code?: string
  readonly error?: string
}

let dir: string
const results = new Map<string, Result>()

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "audit-imports-"))
  const specs = [...SHARED, ...REFUSED.map(([spec]) => spec), ...BUNDLED_WEB_CORE]
  const child = Bun.spawn(
    [process.execPath, join(import.meta.dir, "bundle-imports.ts"), dir, ...specs],
    { stdout: "pipe", stderr: "inherit" },
  )
  const output = await new Response(child.stdout).text()
  expect(await child.exited).toBe(0)
  for (const result of JSON.parse(output) as ReadonlyArray<Result>) results.set(result.spec, result)
}, 120_000)

afterAll(() => rm(dir, { recursive: true, force: true }))

test("every module of the kit is shared", async () => {
  const files = await readdir(join(import.meta.dir, "../../../kit/src"))
  const kit = files.flatMap((file) =>
    file.endsWith(".tsx")
      ? [`@audit/kit/${file.slice(0, -".tsx".length)}`]
      : file.endsWith(".ts")
        ? [`@audit/kit/${file}`]
        : [],
  )
  expect<ReadonlyArray<string>>([...KIT_MODULES].toSorted()).toEqual(kit.toSorted())
})

describe("a module the app shares", () => {
  test.each(SHARED)("%s is read from the app, not bundled", (spec) => {
    const result = results.get(spec)
    expect(result?.error).toBeUndefined()
    expect(result?.code).toContain(`(${JSON.stringify(spec)})`)
    // No Kobalte, no kit source: the bundle holds only the shim.
    expect(result?.code).not.toContain("data-kb")
    expect(result?.code?.length ?? 0).toBeLessThan(8_000)
  })
})

describe("a module that keeps the app's state", () => {
  test.each(REFUSED)("%s fails the build, naming what to use", (spec, instead) => {
    const result = results.get(spec)
    expect(result?.code).toBeUndefined()
    expect(result?.error).toContain(spec)
    expect(result?.error).toMatch(instead)
    expect(refusedImport(spec)).toMatch(instead)
  })
})

describe("a web-core helper that keeps nothing", () => {
  test.each([...BUNDLED_WEB_CORE])("%s is bundled", (spec) => {
    expect(results.get(spec)?.error).toBeUndefined()
  })

  test("its own imports of a shared module read the app's copy", () => {
    // `format.ts` imports `./i18n.ts`.
    expect(results.get("@audit/web-core/format")?.code).toContain(`("@audit/web-core/i18n")`)
  })
})
