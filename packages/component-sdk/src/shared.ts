/**
 * What a component's web bundle and the app agree on, as plain data: the modules a bundle takes
 * from the app instead of carrying its own copy, the ones it may not import at all, where the app
 * publishes its copies, and how a component's stylesheet is scoped (see `scopeStylesheet` in
 * `build.ts`).
 *
 * A module that keeps state, at module level or in the document, must exist once: a second copy
 * in a bundle would keep a second state the app never sees. Solid's reactive graph and contexts,
 * Kobalte's stack of open overlays (which one Escape closes, the focus trap, the scroll lock, the
 * page made inert behind a dialog), the kit's contexts and the toaster all live in modules. So:
 *
 * - Solid and the whole kit are the app's (`SHARED_MODULES`), and with the kit its Kobalte. The
 *   builder replaces each import with a shim that reads the app's copy from
 *   `globalThis[RUNTIME_KEY]`; the app loads a kit module a component asks for only then, and
 *   every component reuses the one download.
 * - Of web-core, the language, the toasts and the screen reader announcements are the app's; a few
 *   helpers that keep nothing (`BUNDLED_WEB_CORE`) are bundled. Every other web-core module is the
 *   app's own machinery (its API client, session, registries, stores): the builder refuses it and
 *   names what the context (`WebContext`) offers instead (`refusedImport`).
 * - Packages whose state the kit already owns (Kobalte) or the app does (its router) are refused
 *   the same way.
 *
 * A bundle records the versions of the packages it was built against and refuses, once, when it
 * loads, to run on another minor.
 */

/** Where the app publishes its shared modules (`ComponentRuntime`). */
export const RUNTIME_KEY = "__auditComponentRuntime"

/** Packages whose version a bundle records and the app must match by major and minor. */
export const VERSIONED_PACKAGES = ["solid-js", "@tanstack/query-core"] as const
export type VersionedPackage = (typeof VERSIONED_PACKAGES)[number]

/** Every module of the kit, as imported: `@audit/kit/<name>` for `.tsx`, with `.ts` for `.ts`. */
export const KIT_MODULES = [
  "@audit/kit/accent.ts",
  "@audit/kit/attached.ts",
  "@audit/kit/avatar",
  "@audit/kit/badge",
  "@audit/kit/banner",
  "@audit/kit/board",
  "@audit/kit/button",
  "@audit/kit/card",
  "@audit/kit/choice",
  "@audit/kit/command",
  "@audit/kit/date",
  "@audit/kit/dialog",
  "@audit/kit/each-by-id",
  "@audit/kit/empty",
  "@audit/kit/escape.ts",
  "@audit/kit/field",
  "@audit/kit/filter-bar",
  "@audit/kit/hover-card",
  "@audit/kit/icon-copy.ts",
  "@audit/kit/kbd",
  "@audit/kit/media.ts",
  "@audit/kit/menu",
  "@audit/kit/metric",
  "@audit/kit/page",
  "@audit/kit/pagination",
  "@audit/kit/polymorphic.ts",
  "@audit/kit/popover",
  "@audit/kit/pressed-keys.ts",
  "@audit/kit/recipes.ts",
  "@audit/kit/resizable",
  "@audit/kit/return-focus.ts",
  "@audit/kit/select",
  "@audit/kit/settings",
  "@audit/kit/sheet-drag.ts",
  "@audit/kit/sheet",
  "@audit/kit/sidebar",
  "@audit/kit/skeleton",
  "@audit/kit/spinner",
  "@audit/kit/split-button",
  "@audit/kit/strings",
  "@audit/kit/table",
  "@audit/kit/tabs",
  "@audit/kit/toast",
  "@audit/kit/today.ts",
  "@audit/kit/tooltip",
  "@audit/kit/tree",
  "@audit/kit/virtual-list",
  "@audit/kit/virtualizer.ts",
] as const

export const SHARED_MODULES = [
  "solid-js",
  "solid-js/web",
  "solid-js/store",
  // The query cache of `context.queryClient`: observers of its own build would weigh a card down.
  "@tanstack/query-core",
  ...KIT_MODULES,
  "@audit/web-core/i18n",
  "@audit/web-core/toast",
  "@audit/web-core/announce",
] as const
export type SharedModule = (typeof SHARED_MODULES)[number]

/** Web-core modules a bundle carries a copy of: they keep no state and import none that does. */
export const BUNDLED_WEB_CORE = [
  "@audit/web-core/errors",
  "@audit/web-core/format",
  "@audit/web-core/links",
  "@audit/web-core/list-navigation",
  "@audit/web-core/path",
  "@audit/web-core/platform",
  "@audit/web-core/reduced-motion",
  "@audit/web-core/store",
] as const

/**
 * What a component uses instead of a web-core module it may not import, by the module's path
 * under `@audit/web-core/` (a folder covers what is in it). The first matching entry wins.
 */
const WEB_CORE_INSTEAD: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /^(?:api|preload|query|query-client|queries|route-data|session|upload|file-drops)$/,
    "`context.api` for its own routes and `context.queryClient` for the app's cache",
  ],
  [/^reauth$/, "`context.withProof`"],
  [/^writes$/, '`context.api`: its writes are sent as the app\'s are, covered by "Leave site?"'],
  [/^(?:connection|realtime\/.*|inbox-realtime)$/, "`context.onRealtime`"],
  [/^theme$/, "`context.theme` and `context.token`"],
  [/^entity-links$/, "`context.itemHref` and `context.open`"],
  [
    /^(?:web-features|navigation|actions\/.*|palette\/.*|shortcuts\/.*|inbox|extensions\/.*|tasks\/queries|docs\/workspace-layout)$/,
    "the places of its manifest, implemented in `defineWeb`: the app registers them",
  ],
  [/^(?:sign-in-flow|sign-out|sign-out-flow|person-storage|locale)$/, "`context.user`"],
]

const DEFAULT_INSTEAD =
  "what `context` gives (see docs/components/web-api.md); the app's screens keep this state for themselves"

/** Imports refused outright, with what to use instead. */
const PACKAGES_INSTEAD: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /^@kobalte\/core(?:\/.*)?$/,
    "the kit (`@audit/kit/dialog`, `@audit/kit/menu`…), which is the app's: a second Kobalte keeps a second stack of overlays, so Escape, focus and the scroll lock would fight the app's",
  ],
  [
    /^@tanstack\/solid-router(?:\/.*)?$/,
    "`context.href` and `context.navigate`: a copy of the router does not know the app's",
  ],
  [
    /^@audit\/kit\/(?:kit|tokens)\.css$/,
    "nothing: the app's stylesheet has the kit's styles; style its own elements with `x:` classes",
  ],
]

/**
 * Why a bundle may not import `spec`, naming what to use instead; `undefined` when it may (it is
 * shared, bundled, or another package). `solid-js` parts the app does not share are refused too.
 */
export const refusedImport = (spec: string): string | undefined => {
  if ((SHARED_MODULES as ReadonlyArray<string>).includes(spec)) return undefined
  if (/^solid-js(?:\/.*)?$/.test(spec))
    return `${spec} is not one of the modules the app shares with components; a copy of solid-js would not share the app's state`
  for (const [pattern, instead] of PACKAGES_INSTEAD)
    if (pattern.test(spec)) return `${spec} keeps state the app owns; use ${instead}`
  if (spec.startsWith("@audit/kit/"))
    return `${spec} is not a module of the kit; the kit's are ${KIT_MODULES.join(", ")}`
  if (!spec.startsWith("@audit/web-core/")) return undefined
  if ((BUNDLED_WEB_CORE as ReadonlyArray<string>).includes(spec.replace(/\.ts$/, "")))
    return undefined
  const path = spec.slice("@audit/web-core/".length).replace(/\.ts$/, "")
  const instead = WEB_CORE_INSTEAD.find(([pattern]) => pattern.test(path))?.[1] ?? DEFAULT_INSTEAD
  return `${spec} is the app's own: a component's copy would not share the app's state; use ${instead}`
}

/** Whether two versions share major and minor: a bundle built for 1.9.x runs on 1.9.y. */
export const sameMinor = (built: string, running: string): boolean => {
  const [a, b] = [built, running].map((version) => version.split(".").slice(0, 2).join("."))
  return a === b
}

/** What the app publishes on `globalThis[RUNTIME_KEY]`. */
export interface ComponentRuntime {
  /**
   * The app's copy of a shared module, by import name; `undefined` for one it does not share. A
   * bundle's shims wait for the modules it imports before its code runs (top-level `await`), so
   * the app downloads only those.
   */
  readonly load: (spec: string) => Promise<Readonly<Record<string, unknown>>> | undefined
  /** The versions of `VERSIONED_PACKAGES` the app runs. */
  readonly versions: Readonly<Record<string, string>>
}

/** Tailwind prefix of a component's own utility classes (`x:flex`, `x:md:p-4`). */
export const COMPONENT_CLASS_PREFIX = "x"

/** The attribute on the element that wraps everything a component renders. */
export const COMPONENT_SCOPE_ATTRIBUTE = "data-audit-component"

/** The cascade layer of every component stylesheet; it comes after the app's own layers. */
export const COMPONENT_STYLE_LAYER = "audit-components"
