import { describe, expect, test } from "bun:test"
import { directIconImports, groupModules, iconModules, pruneUnusedImports } from "./chunks.ts"

describe("icon imports", () => {
  const modules = iconModules(
    [
      "export { default as KeyRound, default as KeyRoundIcon, default as LucideKeyRound } from './icons/key-round.mjs';",
      "export { default as Pencil, default as Edit } from './icons/pencil.mjs';",
      "export { LucideProvider, useLucideContext } from './context.mjs';",
    ].join("\n"),
  )

  test("every name of an icon leads to its module", () => {
    expect(modules.get("KeyRoundIcon")).toBe("lucide-react/icons/key-round")
    expect(modules.get("Edit")).toBe("lucide-react/icons/pencil")
    expect(modules.has("LucideProvider")).toBe(false)
  })

  test("icons are imported from their module; types and the rest stay with the index", () => {
    const code = [
      'import { KeyRound, Edit as EditIcon, type LucideIcon } from "lucide-react"',
      'import { LucideProvider } from "lucide-react"',
      "const icons: LucideIcon[] = [KeyRound, EditIcon]",
    ].join("\n")
    expect(directIconImports(code, modules)).toBe(
      [
        'import KeyRound from "lucide-react/icons/key-round";import EditIcon from "lucide-react/icons/pencil";import type { LucideIcon } from "lucide-react";',
        'import { LucideProvider } from "lucide-react"',
        "const icons: LucideIcon[] = [KeyRound, EditIcon]",
      ].join("\n"),
    )
    expect(directIconImports('import { Thing } from "elsewhere"', modules)).toBeUndefined()
  })
})

describe("route files after code splitting", () => {
  test("imports only the split-off component used are dropped; the rest stay", () => {
    const code = [
      'const $$splitComponentImporter = () => import("/src/routes/chat.tsx?tsr-split=component");',
      'import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";',
      'import { ResizablePanel } from "@audit/ui/resizable.tsx";',
      'import { validateSearch as validate, $helper } from "./search.ts";',
      'import { parse } from "./parse.ts";',
      "export const Route = createFileRoute('/chat')({",
      "  validateSearch: (search) => ({ ...validate(search), page: $helper(search) }),",
      "  component: lazyRouteComponent($$splitComponentImporter, 'component'),",
      "});",
    ].join("\n")
    const pruned = pruneUnusedImports(code) ?? ""
    expect(pruned).not.toContain("resizable")
    expect(pruned).not.toContain("./parse.ts")
    expect(pruned).toContain('import { validateSearch as validate, $helper } from "./search.ts";')
    expect(pruned).toContain("@tanstack/react-router")
    expect(pruneUnusedImports(pruned)).toBeUndefined()
  })
})

describe("chunk groups", () => {
  const graph = {
    "/a/src/routes/_app.tsx?tsr-split=component": ["/a/src/components/app-shell.tsx"],
    "/a/src/components/app-shell.tsx": ["/a/src/lib/realtime.ts", "/a/packages/ui/src/menu.tsx"],
    "/a/src/components/extensions/bridge.tsx": ["/a/src/components/extensions/loader.ts"],
    "/a/src/routes/login.tsx?tsr-split=component": ["/a/packages/ui/src/input.tsx"],
    "/a/src/routes/_app.calendar.tsx?tsr-split=component": ["/a/src/components/calendar.tsx"],
  } as Record<string, ReadonlyArray<string>>
  const ids = [...new Set([...Object.keys(graph), ...Object.values(graph).flat()])]
  const groups = groupModules({ ids, importsOf: (id) => graph[id] ?? [] })

  test("signed-in: the layout and the bridge with their imports, not a page's own code", () => {
    expect([...groups.signedIn].toSorted()).toEqual([
      "/a/packages/ui/src/menu.tsx",
      "/a/src/components/app-shell.tsx",
      "/a/src/components/extensions/bridge.tsx",
      "/a/src/components/extensions/loader.ts",
      "/a/src/lib/realtime.ts",
      "/a/src/routes/_app.tsx?tsr-split=component",
    ])
  })

  test("signed-out: the pages outside the layout with their imports", () => {
    expect([...groups.signedOut].toSorted()).toEqual([
      "/a/packages/ui/src/input.tsx",
      "/a/src/routes/login.tsx?tsr-split=component",
    ])
  })
})
