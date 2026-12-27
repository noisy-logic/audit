import { detectLocale, type Locale } from "@audit/i18n"
import { i18n, loadCatalog, rememberLocale } from "@audit/web-core/i18n"

/**
 * Puts the interface in the person's language: their profile's, else the workspace default, else
 * the browser's. Only that language's catalog is downloaded. The app remounts on the change (the
 * kit reads its strings once), so this runs only when the language really differs.
 */
export const followLocale = async (profile: Locale | null, workspace: Locale): Promise<void> => {
  const locale = detectLocale({
    profile,
    navigatorLanguages: navigator.languages,
    workspaceDefault: workspace,
  })
  rememberLocale(locale)
  if (locale === i18n.locale) return
  await loadCatalog(locale)
  document.documentElement.lang = locale
  i18n.activate(locale)
}
