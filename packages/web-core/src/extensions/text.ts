import type { LocalizedText } from "@audit/domain/components/manifest"

/**
 * A manifest text in `locale`: the exact locale, then its language (`pt` for `pt-BR`), then any
 * locale of that language, then English.
 */
export const localized = (text: LocalizedText, locale: string): string => {
  if (typeof text === "string") return text
  const language = locale.split("-")[0] ?? locale
  const sameLanguage = Object.keys(text).find((key) => key.split("-")[0] === language)
  return (
    text[locale] ??
    text[language] ??
    (sameLanguage === undefined ? undefined : text[sameLanguage]) ??
    text.en ??
    ""
  )
}

/** A component's own page path below `/x/<id>`, as an app path. */
export const componentHref = (componentId: string, path: string): string =>
  `/x/${componentId}${path === "/" ? "" : path}`

/** A path segment decoded; a malformed escape stays as typed rather than failing the page. */
const decodeSegment = (segment: string): string => {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

export interface PageMatch<P> {
  readonly page: P
  readonly params: Readonly<Record<string, string>>
}

/**
 * The manifest page `path` is, with its `:name` values. Literal segments win over parameters, so
 * `/notes/new` is found before `/notes/:id`.
 */
export const matchPage = <P extends { readonly path: string }>(
  pages: ReadonlyArray<P>,
  path: string,
): PageMatch<P> | null => {
  const segments = path.split("/").filter((segment) => segment !== "")
  let best: { match: PageMatch<P>; literals: number } | null = null
  for (const page of pages) {
    const pattern = page.path.split("/").filter((segment) => segment !== "")
    if (pattern.length !== segments.length) continue
    const params: Record<string, string> = {}
    let literals = 0
    const fits = pattern.every((part, index) => {
      const segment = segments[index] ?? ""
      if (part.startsWith(":")) {
        params[part.slice(1)] = decodeSegment(segment)
        return true
      }
      literals += 1
      return part === segment
    })
    if (fits && (best === null || literals > best.literals)) {
      best = { match: { page, params }, literals }
    }
  }
  return best?.match ?? null
}
