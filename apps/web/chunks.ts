/**
 * How the build groups modules into files. Left alone, the bundler gives every set of modules
 * shared by a different set of lazy routes its own file: a signed-in screen fetched about 190
 * files, most under 2 KB (one per icon, one per kit part). Four groups replace that:
 *
 * - `shell`: what the entry imports statically. Every page runs it anyway.
 * - `public`: what the signed-out pages (sign-in, setup, invites, password reset) import besides,
 *   so they do not download the signed-in app.
 * - `app`: what every signed-in screen imports statically on top (the `_app` layout's component
 *   and the component bridge, with their imports), found from the module graph at build time.
 * - `kit`: the rest of the UI kit, icons and headless parts, shared by two routes or more: one
 *   file for what the routes use, never part of the shell.
 *
 * Route code and heavy libraries (editor, graph, calendar, math…) keep their own files and load
 * with the route that needs them. The module graph only says which modules a module imports, not
 * which of their exports it uses, so icons are imported one by one (`lucideIcons`): through the
 * package's index every icon would count as imported by everything.
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import type { Plugin } from "vite"

/** The modules every signed-in screen loads: the layout's component and the component bridge. */
export const SIGNED_IN_ROOTS: ReadonlyArray<RegExp> = [
  /[\\/]src[\\/]routes[\\/]_app\.tsx\?tsr-split=component$/,
  /[\\/]src[\\/]components[\\/]extensions[\\/]bridge\.tsx$/,
]

/** The lazy parts of routes outside the signed-in layout. */
export const SIGNED_OUT_ROOT = /[\\/]src[\\/]routes[\\/](?!_app|__root)[^\\/]+\.tsx\?tsr-split=/

/** The UI kit and the libraries only it and the screens' controls use. */
export const KIT_MODULE =
  /[\\/]packages[\\/]ui[\\/]src[\\/]|[\\/]node_modules[\\/](?:\.bun[\\/][^\\/]+[\\/]node_modules[\\/])?(?:@base-ui|@floating-ui|lucide-react|tabbable)[\\/]/

/** `roots` with every module they import statically, transitively. */
export const staticClosure = (
  roots: Iterable<string>,
  importsOf: (id: string) => ReadonlyArray<string>,
): Set<string> => {
  const seen = new Set<string>()
  const pending = [...roots]
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (seen.has(id)) continue
    seen.add(id)
    pending.push(...importsOf(id))
  }
  return seen
}

export interface ModuleGraph {
  readonly ids: ReadonlyArray<string>
  readonly importsOf: (id: string) => ReadonlyArray<string>
}

/** The modules of the `public` and `app` groups. */
export interface ModuleGroups {
  readonly signedOut: ReadonlySet<string>
  readonly signedIn: ReadonlySet<string>
}

/** What the signed-out pages and every signed-in screen import statically. */
export const groupModules = (graph: ModuleGraph): ModuleGroups => ({
  signedOut: staticClosure(
    graph.ids.filter((id) => SIGNED_OUT_ROOT.test(id)),
    graph.importsOf,
  ),
  signedIn: staticClosure(
    graph.ids.filter((id) => SIGNED_IN_ROOTS.some((root) => root.test(id))),
    graph.importsOf,
  ),
})

let groups: ModuleGroups = { signedOut: new Set(), signedIn: new Set() }

/** Groups the modules once the module graph is complete, before chunks are made. */
export const groupChunkModules: Plugin = {
  name: "audit:group-chunk-modules",
  apply: "build",
  buildEnd() {
    groups = groupModules({
      ids: [...this.getModuleIds()],
      importsOf: (id) => this.getModuleInfo(id)?.importedIds ?? [],
    })
  },
}

/**
 * The groups for `build.rolldownOptions.output.codeSplitting`, highest priority first: a group
 * takes a module's static imports along unless a group before it took them, so the entry's code
 * stays in `shell` and the signed-out pages' code in `public`.
 */
export const CHUNK_GROUPS = [
  { name: "shell", tags: ["$initial" as const], priority: 40 },
  { name: "public", test: (id: string) => groups.signedOut.has(id), priority: 30 },
  { name: "app", test: (id: string) => groups.signedIn.has(id), priority: 20 },
  { name: "kit", test: KIT_MODULE, minShareCount: 2, priority: 10 },
]

const NAMED_IMPORT = /^import\s*\{([^}]*)\}\s*from\s*("[^"]+"|'[^']+');?[ \t]*\n?/gm

/**
 * Drops the named imports a module no longer uses. The router's code splitting moves a route's
 * component into its own module but leaves the component's imports in the route file, unused;
 * the bundler drops them from the code, but the module graph still counts them, and the `shell`
 * group would take the component's libraries (resizable panels, for one) into every page.
 */
export const pruneUnusedImports = (code: string): string | undefined => {
  let changed = false
  const result = code.replace(NAMED_IMPORT, (statement, list: string) => {
    const rest = code.replace(statement, "")
    const used = list
      .split(",")
      .map((specifier) => specifier.trim().split(/\s+as\s+/))
      .some(([imported = "", local = imported]) =>
        local === ""
          ? false
          : new RegExp(`(?<![\\w$])${local.replaceAll("$", "\\$")}(?![\\w$])`).test(rest),
      )
    if (used) return statement
    changed = true
    return ""
  })
  return changed ? result : undefined
}

/** Applies `pruneUnusedImports` to route files once their component has been split off. */
export const splitRouteImports: Plugin = {
  name: "audit:split-route-imports",
  apply: "build",
  enforce: "post",
  transform(code, id) {
    if (!/[\\/]src[\\/]routes[\\/][^\\/?]+\.tsx$/.test(id) || !code.includes("tsr-split")) {
      return undefined
    }
    const result = pruneUnusedImports(code)
    return result === undefined ? undefined : { code: result, map: null }
  },
}

/** Icon names to their module, from the package index (`export { default as X, … } from './icons/x.mjs'`). */
export const iconModules = (index: string): ReadonlyMap<string, string> => {
  const modules = new Map<string, string>()
  for (const [, names = "", file = ""] of index.matchAll(
    /export \{([^}]+)\} from '\.\/icons\/([\w-]+)\.mjs';/g,
  )) {
    for (const name of names.matchAll(/default as (\w+)/g)) {
      modules.set(name[1] ?? "", `lucide-react/icons/${file}`)
    }
  }
  return modules
}

const LUCIDE_INDEX = fileURLToPath(
  new URL("./node_modules/lucide-react/dist/esm/lucide-react.mjs", import.meta.url),
)

const LUCIDE_IMPORT = /import\s*\{([^}]*)\}\s*from\s*["']lucide-react["'];?/g

/**
 * `import { A, B as C } from "lucide-react"` as one import per icon module. Types and anything
 * that is not an icon stay with the package index.
 */
export const directIconImports = (
  code: string,
  modules: ReadonlyMap<string, string>,
): string | undefined => {
  if (!code.includes("lucide-react")) return undefined
  let changed = false
  const result = code.replace(LUCIDE_IMPORT, (statement, list: string) => {
    const direct: string[] = []
    const rest: string[] = []
    for (const raw of list.split(",")) {
      const specifier = raw.trim()
      if (specifier === "") continue
      const [imported = "", local = imported] = specifier.split(/\s+as\s+/)
      const module = specifier.startsWith("type ") ? undefined : modules.get(imported)
      if (module === undefined) rest.push(specifier)
      else direct.push(`import ${local} from "${module}";`)
    }
    if (direct.length === 0) return statement
    changed = true
    const remaining =
      rest.length === 0
        ? ""
        : rest.every((specifier) => specifier.startsWith("type "))
          ? `import type { ${rest.map((specifier) => specifier.slice(5)).join(", ")} } from "lucide-react";`
          : `import { ${rest.join(", ")} } from "lucide-react";`
    return [...direct, remaining].join("")
  })
  return changed ? result : undefined
}

/** Applies `directIconImports` to the app's own modules. */
export const lucideIcons = (): Plugin => {
  let modules: ReadonlyMap<string, string> = new Map()
  return {
    name: "audit:lucide-icons",
    apply: "build",
    enforce: "pre",
    buildStart() {
      modules = iconModules(readFileSync(LUCIDE_INDEX, "utf8"))
      if (modules.size === 0)
        this.warn("lucide-react's index has no icons: imports stay as they are")
    },
    transform(code, id) {
      if (id.includes("/node_modules/") || !/\.[cm]?[jt]sx?(\?|$)/.test(id)) return undefined
      const result = directIconImports(code, modules)
      return result === undefined ? undefined : { code: result, map: null }
    },
  }
}
