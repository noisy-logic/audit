/**
 * What a component's web bundle and the app agree on, as plain data: the modules a bundle takes
 * from the app instead of carrying its own copy, where the app publishes them, and how a
 * component's stylesheet is scoped (see `scopeStylesheet` in `build.ts`).
 *
 * Solid keeps its reactive graph and its contexts in module state: a second copy in a bundle would
 * neither see the app's owner tree nor update with it, and the same holds for the kit's words and
 * web-core's language. The builder replaces each import of
 * these, also one the kit or web-core makes inside a bundle, with a shim that reads the app's copy
 * from `globalThis[RUNTIME_KEY]`; the rest of the kit and of web-core a component uses is bundled,
 * so it draws with the app's Solid, words and stylesheet and costs the app nothing. A bundle
 * records the versions of the packages it was built against and refuses, once, when it loads, to
 * run on another minor.
 */

/** Where the app publishes its shared modules (`ComponentRuntime`). */
export const RUNTIME_KEY = "__auditComponentRuntime"

/** Packages whose version a bundle records and the app must match by major and minor. */
export const VERSIONED_PACKAGES = ["solid-js"] as const
export type VersionedPackage = (typeof VERSIONED_PACKAGES)[number]

export const SHARED_MODULES = [
  "solid-js",
  "solid-js/web",
  "solid-js/store",
  "@audit/kit/strings",
  "@audit/web-core/i18n",
] as const
export type SharedModule = (typeof SHARED_MODULES)[number]

/**
 * Packages that must come from the app: the builder refuses an import of theirs that is not in
 * `SHARED_MODULES` (`solid-js/h`) instead of bundling a second copy.
 */
export const APP_OWNED_IMPORT = /^solid-js(?:\/.*)?$/

/** The package a shared module belongs to (`solid-js/web` → `solid-js`). */
export const packageOf = (spec: string): string => {
  const parts = spec.split("/")
  return spec.startsWith("@") ? `${parts[0]}/${parts[1]}` : (parts[0] ?? spec)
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
