import "./styles.css"
import { offerReloadOnStaleChunks } from "@audit/web-core/app-update"
import { refuseStrayFileDrops } from "@audit/web-core/file-drops"
import { activateInitialLocale } from "@audit/web-core/i18n"
import { followWorkerNavigation } from "@audit/web-core/worker-navigation"
import { render } from "solid-js/web"
import { App } from "./app.tsx"
import { router } from "./router.tsx"

offerReloadOnStaleChunks(window)
refuseStrayFileDrops(window)

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  followWorkerNavigation(navigator.serviceWorker, (path) => void router.navigate({ href: path }))
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js")
  })
}

const root = document.getElementById("root")
if (root === null) throw new Error("Missing #root element")

// The first paint is in the reader's language: their catalog loads before the app mounts. Without
// any catalog there is no translated text to show, so this one message is in English.
void activateInitialLocale().then(
  (locale) => {
    document.documentElement.lang = locale
    render(() => <App />, root)
  },
  () => {
    root.textContent = "The app could not load. Check your connection and reload the page."
  },
)
