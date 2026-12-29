/**
 * Service worker: precaches the app shell, its light pages and the reader's language; caches
 * on-demand libraries, heavy pages (editors) and other languages when first used; shows
 * Web Push notifications.
 * Built by vite-plugin-pwa (injectManifest); `self.__WB_MANIFEST` is injected at build time.
 */
import { ExpirationPlugin } from "workbox-expiration"
import {
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute,
} from "workbox-precaching"
import { registerRoute } from "workbox-routing"
import { CacheFirst, type StrategyOptions } from "workbox-strategies"
import { isAppRoute } from "@audit/web-core/app-shell"
import { catalogUrl, precacheEntries } from "@audit/web-core/precache-entries"
import { showInClient } from "@audit/web-core/worker-navigation"

interface PushPayload {
  readonly title?: string
  readonly body?: string
  readonly url?: string
}

declare global {
  interface Window {
    readonly __WB_MANIFEST: Array<string | { url: string; revision: string | null }>
  }
}

interface WorkerScope {
  readonly registration: { showNotification(title: string, options?: object): Promise<void> }
  readonly clients: {
    claim(): Promise<void>
    openWindow(url: string): Promise<unknown>
    matchAll(options: { type: "window"; includeUncontrolled: boolean }): Promise<
      ReadonlyArray<{
        url: string
        focus(): Promise<unknown>
        navigate(url: string): Promise<unknown>
        postMessage(message: unknown, transfer: Array<MessagePort>): void
      }>
    >
  }
  skipWaiting(): Promise<void>
  addEventListener(
    type: "install",
    listener: (event: {
      /** Chromium's static routing: these requests never reach the worker. */
      addRoutes?: (
        rules: ReadonlyArray<{ condition: { urlPattern: string }; source: "network" }>,
      ) => Promise<void>
      waitUntil(p: Promise<unknown>): void
    }) => void,
  ): void
  addEventListener(type: "activate", listener: () => void): void
  addEventListener(
    type: "message",
    listener: (event: { data: unknown; waitUntil(p: Promise<unknown>): void }) => void,
  ): void
  addEventListener(
    type: "push",
    listener: (event: {
      data?: { json(): unknown } | null
      waitUntil(p: Promise<unknown>): void
    }) => void,
  ): void
  addEventListener(
    type: "notificationclick",
    listener: (event: {
      notification: { close(): void; data?: { url?: string } }
      waitUntil(p: Promise<unknown>): void
    }) => void,
  ): void
}

const sw = self as unknown as WorkerScope

/** Built files cached when first used: on-demand libraries, heavy pages, other languages. */
const RUNTIME_CACHE = "audit-lazy-assets"

// The build's list (named once: the build replaces this one reference).
const manifest = self.__WB_MANIFEST
precacheAndRoute(precacheEntries(manifest, self.navigator.languages))
cleanupOutdatedCaches()

// Loading any app route (`/inbox`, `/x/mail/…`) gets the precached shell, offline too; the
// client router draws the page. Server paths (API, files, hooks, component files) go to the server.
registerRoute(
  ({ request, url }) =>
    request.mode === "navigate" && url.origin === self.location.origin && isAppRoute(url.pathname),
  createHandlerBoundToURL("/index.html"),
)

// Built files left out of the precache (KaTeX, Mermaid, DOMPurify and their fonts, see
// `precache.ts`): fetched on first use, then served from this cache, offline too. Their names
// carry a content hash, so a cached copy is never stale.
registerRoute(
  ({ url }) => url.origin === self.location.origin && url.pathname.startsWith("/assets/"),
  new CacheFirst({
    cacheName: RUNTIME_CACHE,
    // Workbox's own types disagree under `exactOptionalPropertyTypes`; the plugin is a WorkboxPlugin.
    plugins: [
      new ExpirationPlugin({ maxEntries: 300, purgeOnQuotaError: true }),
    ] as unknown as NonNullable<StrategyOptions["plugins"]>,
  }),
)

// Installed components' web files: their URL names the package's hash, so a cached copy is never
// stale and an update is another URL; the oldest go once the cache holds more. The server answers
// only for an enabled component, and the page asks only for those on its list, so a copy kept
// here after one is turned off is never loaded again.
registerRoute(
  ({ url }) =>
    url.origin === self.location.origin &&
    /^\/components\/[^/]+\/[0-9a-f]{64}\//.test(url.pathname),
  new CacheFirst({
    cacheName: "audit-component-files",
    plugins: [
      new ExpirationPlugin({ maxEntries: 60, purgeOnQuotaError: true }),
    ] as unknown as NonNullable<StrategyOptions["plugins"]>,
  }),
)

// The page tells which language it shows (the profile's may differ from the browser's): its
// catalog joins the runtime cache, so the app opens offline in that language too.
sw.addEventListener("message", (event) => {
  const data = event.data as { readonly type?: unknown; readonly locale?: unknown } | null
  if (data?.type !== "audit:locale" || typeof data.locale !== "string") return
  const url = catalogUrl(manifest, data.locale)
  if (url === undefined) return
  event.waitUntil(
    caches.open(RUNTIME_CACHE).then(async (cache) => {
      if ((await cache.match(url)) === undefined) await cache.add(url)
    }),
  )
})

sw.addEventListener("install", (event) => {
  void sw.skipWaiting()
  // The API goes straight to the network: the worker has nothing to answer it with, and in
  // Chromium a `keepalive` write passed through it is dropped when the page closes, so a draft
  // sent on the way out (a task's title) would be lost. A browser that refuses the rule still
  // installs the worker.
  if (event.addRoutes !== undefined) {
    event.waitUntil(
      event
        .addRoutes([{ condition: { urlPattern: "/api/*" }, source: "network" }])
        .catch(() => undefined),
    )
  }
})

sw.addEventListener("activate", () => {
  void sw.clients.claim()
})

sw.addEventListener("push", (event) => {
  const payload = (event.data?.json() ?? {}) as PushPayload
  event.waitUntil(
    sw.registration.showNotification(payload.title ?? "audit", {
      body: payload.body ?? "",
      icon: "/icon.svg",
      data: { url: payload.url ?? "/" },
    }),
  )
})

sw.addEventListener("notificationclick", (event) => {
  event.notification.close()
  const url = event.notification.data?.url ?? "/"
  event.waitUntil(
    sw.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (windows) => {
      const existing = windows.find((window) => new URL(window.url).origin === self.location.origin)
      if (existing !== undefined) {
        await existing.focus()
        // A component's notification opens its page (`/x/<id>/…`) through the tab's router, so
        // nothing on the page is reloaded away; others only bring the app forward.
        if (url.startsWith("/x/")) await showInClient(existing, url)
        return
      }
      await sw.clients.openWindow(url)
    }),
  )
})
