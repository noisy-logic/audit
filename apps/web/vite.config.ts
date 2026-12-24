import { lingui } from "@lingui/vite-plugin"
import { tanstackRouter } from "@tanstack/router-plugin/vite"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { fileURLToPath, URL } from "node:url"
import { defineConfig, type Plugin, type ProxyOptions } from "vite"
import { VitePWA } from "vite-plugin-pwa"
import { CHUNK_GROUPS, groupChunkModules, lucideIcons, splitRouteImports } from "./chunks.ts"
import { heavyPageFiles, lazyLibraryFiles, type BuiltFile } from "./precache.ts"
import { routePreload } from "./route-preload.ts"

const API_ORIGIN = "http://localhost:3000"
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
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    react(),
    tailwindcss(),
    ...lingui({ macroTransform: true, configPath: linguiConfigPath }),
    findLazyFiles,
    groupChunkModules,
    lucideIcons(),
    splitRouteImports,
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
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      // OpenUI's devtools widget never loads, in development or in a build.
      "@openuidev/devtools": fileURLToPath(
        new URL("./src/components/ai/generated/devtools-stub.ts", import.meta.url),
      ),
    },
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: { groups: CHUNK_GROUPS },
        // Catalogs keep their locale in the name: `check:bundle` budgets them on their own.
        chunkFileNames: ({ facadeModuleId }) => {
          const locale = facadeModuleId?.match(/\/locales\/([^/]+)\/messages\.ts$/)?.[1]
          return locale === undefined
            ? "assets/[name]-[hash].js"
            : `assets/locale-${locale}-[hash].js`
        },
      },
    },
  },
  server: { port: 5173, proxy },
  preview: { host: "localhost", port: 4173, proxy },
})
