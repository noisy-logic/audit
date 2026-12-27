/**
 * What the service worker precaches out of the build's list: the build already left out on-demand
 * libraries and heavy pages (`precache.ts`), and of the catalogs only the reader's own is kept. The
 * other languages, like the heavy pages, are cached by the worker when first used. Used by
 * `sw.ts`; apart so it can be tested.
 */
import { detectLocale } from "@audit/i18n/detect"
import { LOCALES } from "@audit/i18n"

export type ManifestEntry = string | { readonly url: string; readonly revision: string | null }

const urlOf = (entry: ManifestEntry) => (typeof entry === "string" ? entry : entry.url)

// Every locale's name, longest first, so `pt-BR` is not read as `pt`.
const CATALOG = new RegExp(
  `(?:^|/)assets/locale-(${[...LOCALES].toSorted((a, b) => b.length - a.length).join("|")})-[\\w-]+\\.js$`,
)

/** The catalog file of `locale` in the list, if any. */
export const catalogUrl = (
  manifest: ReadonlyArray<ManifestEntry>,
  locale: string,
): string | undefined => manifest.map(urlOf).find((url) => CATALOG.exec(url)?.[1] === locale)

/** The list without the catalogs of languages other than the reader's (from `languages`). */
export const precacheEntries = (
  manifest: ReadonlyArray<ManifestEntry>,
  languages: ReadonlyArray<string>,
): Array<ManifestEntry> => {
  const reader = detectLocale({ navigatorLanguages: languages })
  return manifest.filter((entry) => {
    const locale = CATALOG.exec(urlOf(entry))?.[1]
    return locale === undefined || locale === reader
  })
}
