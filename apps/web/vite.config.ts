import { lingui } from "@lingui/vite-plugin"
import tailwindcss from "@tailwindcss/vite"
import { tanstackRouter } from "@tanstack/router-plugin/vite"
import { fileURLToPath, URL } from "node:url"
import { defineConfig, type Plugin, type ProxyOptions } from "vite"
import { VitePWA } from "vite-plugin-pwa"
import solid from "vite-plugin-solid"
import { heavyPageFiles, lazyLibraryFiles, type BuiltFile } from "./precache.ts"
import { routePreload } from "./route-preload.ts"

const API_ORIGIN = "http://localhost:3000"

/** The largest module, in bytes before minifying, the shared chunk takes. */
const SHARED_MODULE_MAX = 4 * 1024
const SHARED_MODULE =
  /[\\/](apps[\\/]web[\\/]src(?![\\/]components[\\/])|packages[\\/](kit|web-core)[\\/]src(?![\\/](?:extensions[\\/]|web-features\.ts|palette[\\/]commands\.ts))|lucide-solid)[\\/]/
const linguiConfigPath = fileURLToPath(
  new URL("../../packages/i18n/lingui.config.ts", import.meta.url),
)

/** Files left out of the precache: on-demand libraries (KaTeX, Mermaid, DOMPurify…) and heavy pages. */
let lazyFiles = new Set<string>()
const findLazyFiles: Plugin = {
  name: "audit:lazy-library-files",
  apply: "build",
  generateBundle(_options, bundle) {
    const files = bundle as unknown as Record<string, BuiltFile>
    lazyFiles = new Set([...lazyLibraryFiles(files), ...heavyPageFiles(files)])
  },
}

/** The most code, in bytes before minifying, a shared module may bring along with its imports. */
const SHARED_CLOSURE_MAX = 128 * 1024

/**
 * Modules two or more of the app's own entries reach. What the installed components' runtime
 * imports for them does not count (`src/components/shared-modules.ts` names every kit module): it
 * would make a module that one page uses look shared. A module that brings more than
 * `SHARED_CLOSURE_MAX` the shell has not loaded stays out: a group takes a module with all its
 * imports, so one small file reading the editor would hand the editor to every page of the group.
 */
let sharedByApp = new Set<string>()
/** What the sign-in page needs beyond the shell: `codeSplitting` keeps it apart. */
let signInNeeds = new Set<string>()
const countAppSharing: Plugin = {
  name: "audit:app-share-count",
  apply: "build",
  buildEnd() {
    const forComponents = /[\\/]src[\\/]components[\\/]shared-modules\.ts$/
    const closure = (from: string) => {
      const seen = new Set<string>()
      const stack = [from]
      for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
        if (seen.has(id)) continue
        seen.add(id)
        stack.push(...(this.getModuleInfo(id)?.importedIds ?? []))
      }
      return seen
    }
    const entries = new Set<string>()
    const shell = new Set<string>()
    for (const id of this.getModuleIds()) {
      const info = this.getModuleInfo(id)
      if (info === null) continue
      if (info.isEntry) {
        entries.add(id)
        for (const loaded of closure(id)) shell.add(loaded)
      }
      if (!forComponents.test(id))
        for (const target of info.dynamicallyImportedIds) entries.add(target)
    }
    for (const entry of entries)
      if (/[\\/]routes[\\/]sign-in\.tsx\?tsr-split=component/.test(entry))
        signInNeeds = closure(entry)
    const reached = new Map<string, number>()
    for (const entry of entries)
      for (const id of closure(entry)) reached.set(id, (reached.get(id) ?? 0) + 1)
    const brings = (from: string) => {
      let bytes = 0
      for (const id of closure(from))
        if (!shell.has(id)) bytes += this.getModuleInfo(id)?.code?.length ?? 0
      return bytes
    }
    sharedByApp = new Set(
      [...reached].flatMap(([id, count]) =>
        count >= 2 && SHARED_MODULE.test(id) && brings(id) <= SHARED_CLOSURE_MAX ? [id] : [],
      ),
    )
  },
}

// The browser's Origin is the Vite origin; the API checks Origin against AUDIT_URL, so rewrite it.
const proxy = {
  "/api": {
    target: API_ORIGIN,
    changeOrigin: false,
    configure: (p) => p.on("proxyReq", (req) => req.setHeader("origin", API_ORIGIN)),
  },
  "/files": {
    target: API_ORIGIN,
    changeOrigin: false,
    configure: (p) => p.on("proxyReq", (req) => req.setHeader("origin", API_ORIGIN)),
  },
  // Installed components' web modules and stylesheets.
  "/components": { target: API_ORIGIN, changeOrigin: false },
  "/ical": {
    target: API_ORIGIN,
    changeOrigin: false,
    configure: (p) => p.on("proxyReq", (req) => req.setHeader("origin", API_ORIGIN)),
  },
  "/rpc": {
    target: API_ORIGIN.replace("http", "ws"),
    ws: true,
    changeOrigin: false,
    configure: (p) => p.on("proxyReqWs", (req) => req.setHeader("origin", API_ORIGIN)),
  },
  "/collab": {
    target: API_ORIGIN.replace("http", "ws"),
    ws: true,
    changeOrigin: false,
    configure: (p) => p.on("proxyReqWs", (req) => req.setHeader("origin", API_ORIGIN)),
  },
} satisfies Record<string, ProxyOptions>

export default defineConfig({
  plugins: [
    // Each page is its own chunk (`?tsr-split=component`), which `route-preload.ts` reads.
    tanstackRouter({ target: "solid", autoCodeSplitting: true }),
    // Macros are expanded before Solid compiles the JSX.
    ...lingui({ macroTransform: true, configPath: linguiConfigPath }),
    solid(),
    tailwindcss(),
    findLazyFiles,
    countAppSharing,
    routePreload(),
    VitePWA({
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      injectRegister: false,
      registerType: "autoUpdate",
      devOptions: { enabled: false },
      manifest: {
        name: "audit",
        short_name: "audit",
        display: "standalone",
        theme_color: "#4f46e5",
        background_color: "#ffffff",
        icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }],
      },
      injectManifest: {
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
        // On-demand libraries are cached when first used (`src/sw.ts`), not precached for all.
        manifestTransforms: [
          async (entries) => ({
            manifest: entries.filter((entry) => !lazyFiles.has(entry.url)),
            warnings: [],
          }),
        ],
      },
    }),
  ],
  build: {
    rolldownOptions: {
      output: {
        // Catalogs keep their locale in the name: `check:bundle` budgets them on their own.
        chunkFileNames: ({ facadeModuleId, name }) => {
          // A group shared by pages is named after all of them.
          if (name.startsWith("pages~")) return "assets/pages-[hash].js"
          if (name.startsWith("writing~")) return "assets/writing-[hash].js"
          const locale = facadeModuleId?.match(/\/locales\/([^/]+)\/messages\.ts$/)?.[1]
          return locale === undefined
            ? "assets/[name]-[hash].js"
            : `assets/locale-${locale}-[hash].js`
        },
        codeSplitting: {
          // Small modules several pages share (an icon, a link helper, a store) would each be a file
          // of a few hundred bytes, and over HTTP/1.1 every file costs a round trip, so they are
          // gathered, in two ways: what the shell itself needs in one file that loads with it, and
          // what only pages share by the pages that use it, so no page's code reaches the others.
          groups: [
            {
              name: "shared",
              tags: ["$initial"],
              test: SHARED_MODULE,
              maxModuleSize: SHARED_MODULE_MAX,
            },
            // The first page people see gets a file of its own: gathered with the pages' code, its
            // few parts would bring whatever else happens to be used by the same pages.
            {
              name: "sign-in-parts",
              test: (id) => signInNeeds.has(id) && sharedByApp.has(id),
              // Larger ones too (the brand colour): left out, one came with the pages' group it was
              // imported by, and brought the editor's helpers to Projects.
              maxModuleSize: 2 * SHARED_MODULE_MAX,
            },
            // The editor's and the chat's own parts, by the pages that write: among the pages' they
            // came along to lists that have neither (Projects).
            {
              name: "writing",
              test: (id) => sharedByApp.has(id) && /[\\/](editor|chat)[\\/]/.test(id),
              maxModuleSize: SHARED_MODULE_MAX,
              entriesAware: true,
              entriesAwareMergeThreshold: 20 * 1024,
            },
            {
              name: "pages",
              test: (id) => sharedByApp.has(id),
              minShareCount: 2,
              maxModuleSize: SHARED_MODULE_MAX,
              entriesAware: true,
              // Below this, a group joins the one whose pages are closest to its own. At 20 KB a
              // screen loads about 7 files fewer and, compressed together, fewer bytes too; from
              // 24 KB on, joined groups import each other in a circle, which `check:bundle` refuses.
              entriesAwareMergeThreshold: 20 * 1024,
            },
          ],
        },
      },
    },
  },
  server: { port: 5173, proxy },
  preview: { host: "localhost", port: 4173, proxy },
})
