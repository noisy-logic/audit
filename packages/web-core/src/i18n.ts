import { i18n, type Messages } from "@lingui/core"
import { DEFAULT_LOCALE, detectLocale, isLocale, type Locale } from "@audit/i18n"

/**
 * The single Lingui instance for the SPA; `AppProviders` activates the resolved locale. It is
 * Lingui's global instance because `t` from `@lingui/core/macro` (route crumbs, non-component code)
 * always binds to it.
 *
 * No catalog ships in the app shell: each reader downloads only their own language, before the
 * app mounts (`activateInitialLocale`).
 */
export { i18n }

const loaders: Record<Locale, () => Promise<{ readonly messages: Messages }>> = {
  en: () => import("@audit/i18n/locales/en"),
  es: () => import("@audit/i18n/locales/es"),
  "pt-BR": () => import("@audit/i18n/locales/pt-BR"),
}

const loaded = new Set<Locale>()

/** Whether `locale`'s catalog is loaded, so it can be activated without waiting. */
export const hasCatalog = (locale: Locale): boolean => loaded.has(locale)

/** Loads `locale`'s catalog into the instance (once). */
export const loadCatalog = async (locale: Locale): Promise<void> => {
  if (loaded.has(locale)) return
  const { messages } = await loaders[locale]()
  i18n.load(locale, messages)
  loaded.add(locale)
}

/** Where the last applied locale is remembered, so the next visit starts in it. */
export const LOCALE_STORAGE_KEY = "audit.locale"

/** Remembers the locale the app applied, for the next first paint. */
export const rememberLocale = (locale: Locale): void => {
  // The service worker keeps this language's catalog for offline use.
  navigator.serviceWorker?.controller?.postMessage({ type: "audit:locale", locale })
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, locale)
  } catch {
    // Storage can be unavailable (private mode, quota); the next visit then detects again.
  }
}

/** The locale remembered from the last visit, if any. */
export const rememberedLocale = (): Locale | null => {
  try {
    const stored = localStorage.getItem(LOCALE_STORAGE_KEY)
    return isLocale(stored) ? stored : null
  } catch {
    return null
  }
}

/**
 * Activates the locale the first paint should use before the app mounts: the one applied last
 * time (it follows the person's profile), else the browser's. Without it, a Spanish or Portuguese
 * reader would see English until their catalog loaded, then the page would switch language.
 * Falls back to English when that catalog cannot load, and rejects when neither can.
 */
export const activateInitialLocale = async (): Promise<Locale> => {
  const locale = detectLocale({
    profile: rememberedLocale(),
    navigatorLanguages: navigator.languages,
    workspaceDefault: null,
  })
  const active = await loadCatalog(locale).then(
    () => locale,
    () => loadCatalog(DEFAULT_LOCALE).then(() => DEFAULT_LOCALE),
  )
  i18n.activate(active)
  return active
}
