/**
 * The assistant's words in the reader's language, and only those: every place awaits `loadWords`
 * before it is drawn, so the other languages never download. Kept apart from `app.tsx` so the
 * entry module can start the download without loading the interface's code.
 */
import type { Word } from "./i18n.ts"

export type Words = Readonly<Record<Word, string>>

/** The catalog of `locale`: its language's, else English, as `context.messages` picks. */
const catalogOf = (locale: string): Promise<Words> => {
  const language = locale.split("-")[0]
  if (language === "pt") return import("./i18n-pt.ts").then((module) => module.pt)
  if (language === "es") return import("./i18n-es.ts").then((module) => module.es)
  return import("./i18n.ts").then((module) => module.en)
}

const catalogs = new Map<string, Promise<Words>>()
let current: { readonly locale: string; readonly words: Words } | undefined

/** Downloads the words of `locale`, once, and makes them the ones `loadedWords` gives. */
export const loadWords = async (locale: string): Promise<void> => {
  let catalog = catalogs.get(locale)
  if (catalog === undefined) {
    catalog = catalogOf(locale)
    catalogs.set(locale, catalog)
  }
  current = { locale, words: await catalog }
}

/** The words last loaded, with their locale. */
export const loadedWords = () => current
