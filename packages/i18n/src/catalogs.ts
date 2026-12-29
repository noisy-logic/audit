import { type I18n, i18n as globalI18n } from "@lingui/core"
import { messages as en } from "./locales/en/messages.ts"
import { messages as enServer } from "./locales/en/server.ts"
import { messages as es } from "./locales/es/messages.ts"
import { messages as esServer } from "./locales/es/server.ts"
import { messages as ptBR } from "./locales/pt-BR/messages.ts"
import { messages as ptBRServer } from "./locales/pt-BR/server.ts"
import type { Locale } from "./locale.ts"

/**
 * Compiled Lingui catalogs, keyed by locale, for the server and tests: the interface's messages and
 * those only the server says. The web app does not import this module: it loads the interface's
 * messages alone, the default catalog up front and the others on demand.
 */
export const catalogs: Record<Locale, typeof en> = {
  en: { ...en, ...enServer },
  "pt-BR": { ...ptBR, ...ptBRServer },
  es: { ...es, ...esServer },
}

/** Loads every catalog and activates `locale` on Lingui's global instance. */
export const createI18n = (locale: Locale): I18n => {
  globalI18n.load(catalogs)
  globalI18n.activate(locale)
  return globalI18n
}
