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
const VIRTUALIZER = /[\\/]packages[\\/]kit[\\/]src[\\/]virtualizer\.ts$/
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

/**
 * Modules two or more of the app's own entries reach, the imports the installed components' runtime
 * makes for them aside (`src/components/shared-modules.ts` names every kit module): those make a
 * module used by one page look shared, and the `shared` chunk would take it, with its
 * dependencies, into the shell.
 */
let sharedByApp = new Set<string>()
const countAppSharing: Plugin = {
  name: "audit:app-share-count",
  apply: "build",
  buildEnd() {
    const forComponents = /[\\/]src[\\/]components[\\/]shared-modules\.ts$/
    const entries = new Set<string>()
    for (const id of this.getModuleIds()) {
      const info = this.getModuleInfo(id)
      if (info === null) continue
      if (info.isEntry) entries.add(id)
      if (!forComponents.test(id))
        for (const target of info.dynamicallyImportedIds) entries.add(target)
    }
    const reached = new Map<string, number>()
    for (const entry of entries) {
      const seen = new Set<string>()
      const stack = [entry]
      for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
        if (seen.has(id)) continue
        seen.add(id)
        stack.push(...(this.getModuleInfo(id)?.importedIds ?? []))
      }
      for (const id of seen) reached.set(id, (reached.get(id) ?? 0) + 1)
    }
    sharedByApp = new Set([...reached].flatMap(([id, count]) => (count >= 2 ? [id] : [])))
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
        chunkFileNames: ({ facadeModuleId }) => {
          const locale = facadeModuleId?.match(/\/locales\/([^/]+)\/messages\.ts$/)?.[1]
          return locale === undefined
            ? "assets/[name]-[hash].js"
            : `assets/locale-${locale}-[hash].js`
        },
        codeSplitting: {
          groups: [
            {
              // Small modules several pages share (an icon, a link helper, a store) would each be
              // a file of a few hundred bytes, and over HTTP/1.1 every file costs a round trip:
              // they go into one file instead. That file loads with the shell and a module it takes
              // brings its imports: a small module pages share must not import a page's code, and
              // the virtualizer, small but bringing its library, stays with the pages that scroll.
              // The installed components' runtime stays out too: it loads only in a workspace that
              // has some.
              name: "shared",
              test: (id) => SHARED_MODULE.test(id) && !VIRTUALIZER.test(id) && sharedByApp.has(id),
              minShareCount: 2,
              maxModuleSize: SHARED_MODULE_MAX,
            },
          ],
        },
      },
    },
  },
  server: { port: 5173, proxy },
  preview: { host: "localhost", port: 4173, proxy },
})
