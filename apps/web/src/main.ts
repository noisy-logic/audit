/**
 * The page the server shows while its interface is rebuilt: `index.html` holds it in English; this
 * puts it in the reader's language and keeps the service worker (push, updates) registered.
 */
import "./styles.css"
import { activateInitialLocale } from "@audit/web-core/i18n"
import { pageTexts, translatePage } from "./texts.ts"

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js")
  })
}

// Without a catalog the page stays in English.
void activateInitialLocale().then((locale) => {
  document.documentElement.lang = locale
  translatePage(document, pageTexts())
})
