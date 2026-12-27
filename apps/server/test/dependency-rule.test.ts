/**
 * The layer dependency rule: domain ← contracts / application ← infrastructure / presentation.
 * Domain, contracts and application list what they may import; infrastructure and presentation
 * list what they must not. Relative imports must stay inside the file's package, and `Bun.` marks
 * runtime-specific code. A computed `import()` cannot be checked, so it is refused everywhere but
 * infrastructure, where the component runtime loads an installed bundle by its path at run time.
 *
 * Around the layers:
 * - Composition roots (`apps/server/src` outside `presentation/`: `main.ts`, `cli.ts`,
 *   `composition/`, …) wire every layer, so they may import any package. They reach presentation
 *   only through its entry modules (the app, socket and job wiring), never its internals, and do
 *   no HTTP routing themselves (no `hono`).
 * - `packages/db` (schema and migrations) is a leaf: Drizzle only.
 * - `packages/editor`, `packages/genui` and `packages/i18n` are libraries shared by the web and the
 *   server: no `@audit/*` package and no runtime (`bun`, `node:*`, `Bun.`). Their own tests are not
 *   scanned. The editor reads task refs through `@audit/domain/projects/refs`, the one module that
 *   makes and reads them.
 * - `packages/web-core` is the browser logic every interface shares: no interface framework
 *   (Solid, its bindings and the kits built on them), no app or kit package, no runtime. Its own
 *   tests are not scanned.
 */
import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"

const root = resolve(import.meta.dir, "../../..")

interface Scope {
  readonly name: string
  /** The files checked. */
  readonly dir: string
  /** Relative imports must resolve inside this directory. */
  readonly packageDir: string
  /**
   * Returns the rule a specifier breaks, if any. `target` is the absolute path a relative specifier
   * resolves to.
   */
  readonly violates: (specifier: string, target: string | undefined) => string | undefined
  readonly forbidBun: boolean
  /** The one layer that may `import()` a computed path: a component's unpacked bundle. */
  readonly allowsComputedImport?: true
  /** Files under `dir` the scope does not cover. */
  readonly excludes?: (path: string) => boolean
}

const matches = (specifier: string, rule: string): boolean =>
  specifier === rule || specifier.startsWith(`${rule}/`)

const firstMatch = (specifier: string, rules: ReadonlyArray<string>): string | undefined =>
  rules.find((rule) => matches(specifier, rule))

const isInside = (path: string, dir: string): boolean => path === dir || path.startsWith(`${dir}/`)

/** Effect modules that speak a transport or a database rather than the domain. */
const TRANSPORT_EFFECT = [
  "effect/http",
  "effect/http-api",
  "effect/rpc",
  "effect/socket",
  "effect/sql",
]

const effectExcept = (specifier: string, excluded: ReadonlyArray<string>): boolean =>
  specifier === "effect" ||
  (specifier.startsWith("effect/") && firstMatch(specifier, excluded) === undefined)

/** Allow-list scopes: any bare specifier the predicate refuses is a violation. */
const allowOnly =
  (allowed: (specifier: string) => boolean) =>
  (specifier: string, target: string | undefined): string | undefined =>
    target !== undefined || allowed(specifier) ? undefined : specifier

const APPLICATION_ALLOWED = ["@audit/domain", "@audit/editor", "@audit/i18n", "rrule-temporal"]

const INFRASTRUCTURE_FORBIDDEN = ["@audit/contracts", "@audit/server", "@audit/web", "hono"]

const PRESENTATION_FORBIDDEN = [
  "@audit/infrastructure",
  "@audit/db",
  "drizzle-orm",
  "effect/sql",
  "@effect/sql-pg",
  "pg-boss",
  "better-auth",
]

const serverSrc = join(root, "apps/server/src")
const presentation = join(serverSrc, "presentation")

/** The presentation modules composition roots may import: what they wire, not how it works. */
const PRESENTATION_ENTRIES = [
  "collab/collab.ts",
  "http/app.ts",
  "http/body.ts",
  "http/middleware/client-ip.ts",
  "jobs/workers.ts",
  "realtime/rpc.ts",
  "realtime/socket-tracker.ts",
  "realtime/websocket.ts",
  "socket-data.ts",
  // What the feature registration (`features.ts`) wires: each built-in feature's API and routes.
  "http/api/graph.ts",
].map((entry) => join(presentation, entry))

/** Shared web and server libraries: no workspace package, no runtime. */
const libraryImport = (specifier: string) =>
  !specifier.startsWith("@audit/") &&
  specifier !== "bun" &&
  !specifier.startsWith("bun:") &&
  !specifier.startsWith("node:")
const sharedLibrary = allowOnly(libraryImport)
/** The editor also reads refs through the module that alone makes and reads them. */
const editorLibrary = allowOnly(
  (specifier) => libraryImport(specifier) || specifier === "@audit/domain/projects/refs",
)

const isTestFile = (path: string): boolean => /\.test\.[cm]?[jt]sx?$/.test(path)

/** A package named after the interface framework: `solid-js`, `@tanstack/solid-query`, `lucide-solid`… */
const FRAMEWORK_NAME = /(?:^|[/@-])solid(?:$|[/-])/

/** Interface packages whose names do not say so: the kit, drag and drop, the app's own. */
const INTERFACE_PACKAGES = ["@audit/kit", "@audit/web", "@dnd-kit", "@kobalte"]

/** Browser logic shared by the interfaces: no framework, no interface package, no runtime. */
const frameworkFree = (specifier: string, target: string | undefined): string | undefined =>
  target !== undefined ||
  !(
    FRAMEWORK_NAME.test(specifier) ||
    firstMatch(specifier, INTERFACE_PACKAGES) !== undefined ||
    specifier === "bun" ||
    specifier.startsWith("bun:") ||
    specifier.startsWith("node:")
  )
    ? undefined
    : specifier

const scopes: ReadonlyArray<Scope> = [
  {
    name: "domain",
    dir: "packages/domain/src",
    packageDir: "packages/domain",
    forbidBun: true,
    violates: allowOnly((specifier) => effectExcept(specifier, TRANSPORT_EFFECT)),
  },
  {
    name: "contracts",
    dir: "packages/contracts/src",
    packageDir: "packages/contracts",
    forbidBun: true,
    violates: allowOnly(
      (specifier) => effectExcept(specifier, ["effect/sql"]) || matches(specifier, "@audit/domain"),
    ),
  },
  {
    name: "application",
    dir: "packages/application/src",
    packageDir: "packages/application",
    forbidBun: true,
    violates: allowOnly(
      (specifier) =>
        effectExcept(specifier, TRANSPORT_EFFECT) ||
        firstMatch(specifier, APPLICATION_ALLOWED) !== undefined ||
        specifier === "node:crypto",
    ),
  },
  {
    name: "infrastructure",
    dir: "packages/infrastructure/src",
    packageDir: "packages/infrastructure",
    forbidBun: false,
    allowsComputedImport: true,
    violates: (specifier) => firstMatch(specifier, INFRASTRUCTURE_FORBIDDEN),
  },
  {
    name: "presentation",
    dir: "apps/server/src/presentation",
    packageDir: "apps/server",
    forbidBun: false,
    // Composition roots and the other server modules sit beside presentation, not under it.
    violates: (specifier, target) =>
      target === undefined
        ? firstMatch(specifier, PRESENTATION_FORBIDDEN)
        : isInside(target, serverSrc) && !isInside(target, presentation)
          ? relative(root, target)
          : undefined,
  },
  {
    name: "composition",
    dir: "apps/server/src",
    packageDir: "apps/server",
    forbidBun: false,
    excludes: (path) => isInside(path, presentation),
    violates: (specifier, target) =>
      target === undefined
        ? firstMatch(specifier, ["hono", "@audit/web"])
        : isInside(target, presentation) && !PRESENTATION_ENTRIES.includes(target)
          ? relative(root, target)
          : undefined,
  },
  {
    name: "db",
    dir: "packages/db/src",
    packageDir: "packages/db",
    forbidBun: true,
    violates: allowOnly((specifier) => matches(specifier, "drizzle-orm")),
  },
  {
    name: "editor",
    dir: "packages/editor/src",
    packageDir: "packages/editor",
    forbidBun: true,
    excludes: isTestFile,
    violates: editorLibrary,
  },
  {
    name: "genui",
    dir: "packages/genui/src",
    packageDir: "packages/genui",
    forbidBun: true,
    excludes: isTestFile,
    violates: sharedLibrary,
  },
  {
    name: "web-core",
    dir: "packages/web-core/src",
    packageDir: "packages/web-core",
    forbidBun: true,
    excludes: isTestFile,
    violates: frameworkFree,
  },
  {
    name: "i18n",
    dir: "packages/i18n/src",
    packageDir: "packages/i18n",
    forbidBun: true,
    // Compiled catalogs are generated data: their strings ("re-import (.zip)") are not imports.
    excludes: (file) => isTestFile(file) || /\/locales\/[^/]+\/messages\.ts$/.test(file),
    violates: sharedLibrary,
  },
]

const SOURCE = /\.[cm]?[jt]sx?$/

const sourceFiles = (dir: string): ReadonlyArray<string> => {
  let entries: ReadonlyArray<string>
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }
  return entries.flatMap((entry) => {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return SOURCE.test(entry) ? [path] : []
  })
}

const transpilers = {
  ts: new Bun.Transpiler({ loader: "ts" }),
  tsx: new Bun.Transpiler({ loader: "tsx" }),
}

/**
 * The scanner drops imports TypeScript erases, so type-only clauses are rewritten as value ones
 * first: `import type`, `export type { … } from`, and inline `{ type X }` specifiers.
 */
const withTypeImportsAsValues = (text: string): string =>
  text
    .replaceAll(/\b(import|export)\s+type(?=\s*[{*])/g, "$1")
    .replaceAll(/\bimport\s+type\s+(?!from\s*["'])(?=[\w$])/g, "import ")
    .replaceAll(/\b(?:import|export)\s*(?:[\w$]+\s*,\s*)?\{[^}]*\}/g, (clause) =>
      clause.replaceAll(/([{,]\s*)type\s+(?=[\w$])/g, "$1"),
    )

/** `import("x")` in a type position (`typeof import("x")`), which no transpiler reports. */
const IMPORT_CALL = /\bimport\s*\(\s*(["'`])([^"'`$\n]+)\1\s*\)/g

/**
 * `import(expr)` or `require(expr)` whose specifier is computed and so cannot be checked. A word
 * after a hyphen or a dot is not a call of its own ("re-import (.zip)" in a label, `x.require(`).
 */
const COMPUTED_IMPORT = /(?<![\w$.-])(?:import|require)\s*\(\s*(?!(["'`])[^"'`$\n]*\1\s*\))/

/** Every specifier `text` imports: static, side-effect, re-export, type-only, `require`, dynamic. */
const specifiersOf = (text: string, file: string): ReadonlyArray<string> => {
  const transpiler = file.endsWith("x") ? transpilers.tsx : transpilers.ts
  const scanned = transpiler
    .scanImports(withTypeImportsAsValues(text.replace(/^#!.*/, "")))
    .map((entry) => entry.path)
  const called = [...text.matchAll(IMPORT_CALL)].map((match) => match[2] ?? "")
  return [...new Set([...scanned, ...called])]
}

const violationsIn = (scope: Scope, file: string, text: string): ReadonlyArray<string> => {
  const found = new Set<string>()
  for (const specifier of specifiersOf(text, file)) {
    const target =
      specifier.startsWith(".") || specifier.startsWith("/")
        ? resolve(dirname(file), specifier)
        : undefined
    if (target !== undefined && !isInside(target, join(root, scope.packageDir))) {
      found.add(`outside ${scope.packageDir}: ${relative(root, target)}`)
      continue
    }
    const rule = scope.violates(specifier, target)
    if (rule !== undefined) found.add(rule)
  }
  if (scope.allowsComputedImport !== true && COMPUTED_IMPORT.test(text))
    found.add("computed import")
  if (scope.forbidBun && /\bBun\s*[.[]/.test(text)) found.add("Bun.")
  return [...found].toSorted()
}

const scopeNamed = (name: string): Scope => scopes.find((scope) => scope.name === name)!

describe("layer dependency rule", () => {
  test("no file imports across the rule", () => {
    const violations: Array<string> = []
    for (const scope of scopes) {
      for (const file of sourceFiles(join(root, scope.dir))) {
        if (scope.excludes?.(file) === true) continue
        for (const rule of violationsIn(scope, file, readFileSync(file, "utf8")))
          violations.push(`${relative(root, file)}: ${rule}`)
      }
    }
    expect(violations).toEqual([])
  })

  test("the scanner sees every import form", () => {
    const file = join(root, "packages/application/src/tasks/probe.ts")
    const source = [
      `import 'side-effect-single'`,
      `import "side-effect-double"`,
      `import type { SQL } from "drizzle-orm"`,
      `import { type Hono } from "hono"`,
      `import pg, { type Pool } from "pg-boss"`,
      `export type { Server } from "bun"`,
      `export * from "@audit/infrastructure/database"`,
      `const fs = require('node:fs')`,
      "const http = await import(`effect/http`)",
      `type Socket = typeof import("effect/socket")`,
      `const rpc = import("effect/rpc")`,
      `import { db } from "../../../db/src/schema.ts"`,
      `import { ok } from "../shared/ids.ts"`,
      `import { Effect } from "effect"`,
    ].join("\n")
    expect(violationsIn(scopeNamed("application"), file, source)).toEqual([
      "@audit/infrastructure/database",
      "bun",
      "drizzle-orm",
      "effect/http",
      "effect/rpc",
      "effect/socket",
      "hono",
      "node:fs",
      "outside packages/application: packages/db/src/schema.ts",
      "pg-boss",
      "side-effect-double",
      "side-effect-single",
    ])
  })

  test("computed imports and the Bun global are refused where the layer is runtime-free", () => {
    const file = join(root, "packages/domain/src/probe.ts")
    const source = "const m = await import(`./${name}.ts`)\nconst id = Bun.randomUUIDv7()"
    expect(violationsIn(scopeNamed("domain"), file, source)).toEqual(["Bun.", "computed import"])
  })

  test("only infrastructure may import a computed path", () => {
    const source = "const bundle = await import(path)\nconst again = require(`./${name}`)"
    for (const [scope, file] of [
      ["presentation", "apps/server/src/presentation/http/app.ts"],
      ["composition", "apps/server/src/main.ts"],
      ["application", "packages/application/src/probe.ts"],
      ["contracts", "packages/contracts/src/probe.ts"],
      ["editor", "packages/editor/src/probe.ts"],
    ] as const) {
      expect(violationsIn(scopeNamed(scope), join(root, file), source)).toEqual(["computed import"])
    }
    const runtime = join(root, "packages/infrastructure/src/components/runtime.ts")
    expect(violationsIn(scopeNamed("infrastructure"), runtime, source)).toEqual([])
  })

  test("contracts accept only effect and the domain", () => {
    const file = join(root, "packages/contracts/src/probe.ts")
    const source = [
      `import { sql } from "drizzle-orm"`,
      `import { Hono } from "hono"`,
      `import { serve } from "bun"`,
      `import { SqlClient } from "effect/sql"`,
      `import { HttpApi } from "effect/http-api"`,
      `import { NotFound } from "@audit/domain/errors"`,
    ].join("\n")
    expect(violationsIn(scopeNamed("contracts"), file, source)).toEqual([
      "bun",
      "drizzle-orm",
      "effect/sql",
      "hono",
    ])
  })

  test("presentation stays out of the composition roots and other packages", () => {
    const file = join(root, "apps/server/src/presentation/http/app.ts")
    const source = [
      `import { layers } from "../../composition/layers.ts"`,
      `import { startServer } from '../../main.ts'`,
      `import { Db } from "../../../../../packages/infrastructure/src/database.ts"`,
      `import pkg from "../../../package.json"`,
      `import { mountApi } from "./contract/mount.ts"`,
    ].join("\n")
    expect(violationsIn(scopeNamed("presentation"), file, source)).toEqual([
      "apps/server/src/composition/layers.ts",
      "apps/server/src/main.ts",
      "outside apps/server: packages/infrastructure/src/database.ts",
    ])
  })

  test("composition roots reach presentation only through its entry modules", () => {
    const file = join(root, "apps/server/src/main.ts")
    const source = [
      `import { createHttpApp } from "./presentation/http/app.ts"`,
      `import { codec } from "./presentation/http/contract/codec.ts"`,
      `import { Hono } from "hono"`,
      `import { makeAuth } from "@audit/infrastructure/auth/better-auth"`,
    ].join("\n")
    expect(violationsIn(scopeNamed("composition"), file, source)).toEqual([
      "apps/server/src/presentation/http/contract/codec.ts",
      "hono",
    ])
  })

  test("shared libraries and the schema package stay leaves", () => {
    const library = [
      `import { Editor } from "@tiptap/core"`,
      `import { Actor } from "@audit/domain/actor"`,
      `import { readFile } from "node:fs"`,
    ].join("\n")
    expect(
      violationsIn(scopeNamed("editor"), join(root, "packages/editor/src/probe.ts"), library),
    ).toEqual(["@audit/domain/actor", "node:fs"])
    const schema = [
      `import { pgTable } from "drizzle-orm/pg-core"`,
      `import { Effect } from "effect"`,
    ]
    expect(
      violationsIn(scopeNamed("db"), join(root, "packages/db/src/probe.ts"), schema.join("\n")),
    ).toEqual(["effect"])
  })

  test("the shared web logic stays free of every interface framework", () => {
    const file = join(root, "packages/web-core/src/probe.ts")
    const source = [
      `import { createSignal } from "solid-js"`,
      `import { render } from "solid-js/web"`,
      `import { createQuery } from "@tanstack/solid-query"`,
      `import { useLingui } from "@lingui/solid/macro"`,
      `import { Button } from "@audit/kit/button.tsx"`,
      `import { Dialog } from "@kobalte/core/dialog"`,
      `import { Plus } from "lucide-solid"`,
      `import { DragDropProvider } from "@dnd-kit/solid"`,
      `import { file } from "bun"`,
      `import { QueryClient } from "@tanstack/query-core"`,
      `import { t } from "@lingui/core/macro"`,
      `import { Effect } from "effect"`,
      `import { AuditApi } from "@audit/contracts/api"`,
      `import { solidity } from "solidity-parser"`,
      `import { store } from "./store.ts"`,
    ].join("\n")
    expect(violationsIn(scopeNamed("web-core"), file, source)).toEqual([
      "@audit/kit/button.tsx",
      "@dnd-kit/solid",
      "@kobalte/core/dialog",
      "@lingui/solid/macro",
      "@tanstack/solid-query",
      "bun",
      "lucide-solid",
      "solid-js",
      "solid-js/web",
    ])
  })
})

/**
 * Built-in features that will become components, by the folders and files that are theirs and the
 * names only they use. Outside those and the registration files, nothing imports or names them:
 * core asks the registries they fill (`Contributions`, `ItemResolvers`, `registerWebFeature`), as
 * it asks a component.
 */
const FEATURES: ReadonlyArray<{
  readonly name: string
  readonly paths: ReadonlyArray<string>
  readonly names: RegExp
}> = [
  // A component now: all of it, server and browser modules, is in `components/calendar`.
  {
    name: "calendar",
    paths: ["components/calendar"],
    names:
      /\b(calendars|eventAttendees|eventReminders|CalendarId|EventId|CalendarStore|CalendarReads|CalendarItems|CalendarItem|CalendarQuery|CalendarHttpApi|EventChanged|CalendarChanged|icalTokenHash|ical_token_hash|recurrence_parent_id|EventOccurrence|CalendarSummary|CalendarHost|callCalendarApi|calendarKeys|calendarRealtime|calendarWebFeature|watchCalendar|eventWrites|calendarWrites|parseCalendarSearch|createCalendarDrag|component_calendar|component-calendar)\b/,
  },
  {
    name: "graph",
    paths: [
      "packages/domain/src/graph",
      "packages/contracts/src/graph",
      "packages/application/src/graph",
      "packages/infrastructure/src/persistence/graph.ts",
      "apps/server/src/presentation/http/api/graph.ts",
      "packages/web-core/src/graph",
    ],
    names: /\b(GraphReads|GraphHttpApi|GraphNodeType|callGraphApi|graphKeys|graphWebFeature)\b/,
  },
  // A component now: all of it is in `components/assistant`; core keeps no table, key or name of it.
  {
    name: "assistant",
    paths: ["components/assistant"],
    names:
      /\b(AiModels|AiProviderGateway|AiConfigStore|AiConversationStore|AiProposalStore|AiIndexStore|AiUpkeepStore|AiUsageStore|AiReads|AiHttpApi|AiRpcs|AiUnavailable|AiEndpointPolicy|AiActor|aiProviders|aiConversations|aiMessages|aiProposals|aiSettings|aiUsage|aiUserPreferences|aiKeys|ai_providers|ai_settings|ai_conversations|ai_messages|ai_proposals|ai_usage|ai_user_preferences|ai_digest|ai_proposal|embeddings|callAssistantApi|assistantWebFeature|component_assistant|component-assistant)\b/,
  },
]

/** The files that list the features: the server's, with their adapters, APIs and routes, and the web's. */
const FEATURE_REGISTRATIONS = [
  join(root, "apps/server/src/features.ts"),
  join(root, "packages/web-core/src/built-in-features.ts"),
]

/** Core, on the server and the web logic every interface shares. */
const CORE_DIRS = [
  "packages/domain/src",
  "packages/contracts/src",
  "packages/application/src",
  "packages/infrastructure/src",
  "packages/db/src",
  "apps/server/src",
  "packages/web-core/src",
]

/** `@audit/<package>/<path>` as the file it resolves to (`exports: { "./*": "./src/*.ts" }`). */
const resolveSpecifier = (file: string, specifier: string): string | undefined => {
  if (specifier.startsWith(".")) return resolve(dirname(file), specifier)
  const match = /^@audit\/([^/]+)\/(.+)$/.exec(specifier)
  if (match === null) return undefined
  const dir = match[1] === "server" ? "apps/server" : `packages/${match[1]}`
  const sub = match[2]!.startsWith("src/") ? match[2]! : `src/${match[2]}`
  return join(root, dir, sub.endsWith(".ts") || sub.endsWith(".tsx") ? sub : `${sub}.ts`)
}

const featureOf = (path: string) =>
  FEATURES.find((feature) =>
    feature.paths.some((owned) => isInside(path, join(root, owned)) || path === join(root, owned)),
  )

/** The code without its comments, so prose may still say what a seam is for. */
const withoutComments = (text: string) =>
  text.replaceAll(/\/\*[\s\S]*?\*\//g, "").replaceAll(/(^|\s)\/\/.*$/gm, "$1")

const featureViolations = (file: string, text: string): ReadonlyArray<string> => {
  const found: Array<string> = []
  for (const specifier of specifiersOf(text, file)) {
    const target = resolveSpecifier(file, specifier)
    const feature = target === undefined ? undefined : featureOf(target)
    if (feature !== undefined) found.push(`imports ${feature.name}: ${specifier}`)
  }
  const code = withoutComments(text)
  for (const feature of FEATURES) {
    for (const line of code.split("\n")) {
      const name = feature.names.exec(line)?.[0]
      if (name !== undefined) found.push(`names ${feature.name}: ${name}`)
    }
  }
  return [...new Set(found)]
}

describe("built-in features stay out of core", () => {
  test("outside its own files and the registration, no core file imports or names a feature", () => {
    const violations: Array<string> = []
    for (const dir of CORE_DIRS) {
      for (const file of sourceFiles(join(root, dir))) {
        if (
          isTestFile(file) ||
          FEATURE_REGISTRATIONS.includes(file) ||
          featureOf(file) !== undefined
        )
          continue
        for (const rule of featureViolations(file, readFileSync(file, "utf8")))
          violations.push(`${relative(root, file)}: ${rule}`)
      }
    }
    expect(violations).toEqual([])
  })

  test("an import or a name of a feature in core is caught", () => {
    const file = join(root, "packages/application/src/search/example.ts")
    const source = [
      `import { createToolbox } from "../../../../components/assistant/src/toolbox.ts"`,
      `import type { GraphReads } from "../graph/ports.ts"`,
      `import { watchCalendar } from "../../../../components/calendar/src/web/live.ts"`,
      `// AiModels in a comment is prose`,
      `const table = aiProviders`,
      `await sql\`select 1 from component_assistant.ai_settings\``,
    ].join("\n")
    expect(featureViolations(file, source)).toEqual([
      "imports assistant: ../../../../components/assistant/src/toolbox.ts",
      "imports graph: ../graph/ports.ts",
      "imports calendar: ../../../../components/calendar/src/web/live.ts",
      "names calendar: watchCalendar",
      "names graph: GraphReads",
      "names assistant: aiProviders",
      "names assistant: component_assistant",
    ])
  })
})

/** A library that is AI: a model client, generated interfaces, or the assistant's own code. */
const AI_LIBRARY =
  /\/node_modules\/(?:@effect\/ai[^/]*|@ai-sdk\/|ai\/|openai\/|@anthropic-ai\/|effect\/dist\/ai\/)|\/packages\/genui\/|\/components\/assistant\//

/** Every module `entries` load, following the workspace's own files; third-party ones are leaves. */
const importGraph = (entries: ReadonlyArray<string>): ReadonlyArray<string> => {
  const seen = new Set<string>()
  const queue = [...entries]
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) continue
    seen.add(file)
    if (file.includes("/node_modules/") || !SOURCE.test(file)) continue
    for (const specifier of specifiersOf(readFileSync(file, "utf8"), file)) {
      if (specifier.startsWith("bun") || specifier.startsWith("node:")) continue
      let resolved: string
      try {
        resolved = realpathSync(Bun.resolveSync(specifier, dirname(file)))
      } catch {
        continue
      }
      if (!seen.has(resolved)) queue.push(resolved)
    }
  }
  return [...seen]
}

describe("the base without AI", () => {
  test("the server and its CLI load no AI library: a model client comes only with a component", () => {
    const loaded = importGraph(
      ["apps/server/src/main.ts", "apps/server/src/cli.ts"].map((entry) => join(root, entry)),
    )
    expect(loaded.length).toBeGreaterThan(100)
    expect(
      loaded.filter((path) => AI_LIBRARY.test(path)).map((path) => relative(root, path)),
    ).toEqual([])
  })
})
