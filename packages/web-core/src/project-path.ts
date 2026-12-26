import { readSlug } from "@audit/domain/projects/refs"

/**
 * The canonical address for a `/p/<slug>…` href, or `null` when it already is one. A slug typed in
 * any case or with accents (`/p/São-Paulo/t/1`) leads to the one slugs are made as
 * (`/p/sao-paulo/t/1`); the bare project address (`/p/engineering`) opens its board. The rest of
 * the path, the query and the hash are kept. An old slug of a renamed project is corrected by the
 * server's answer (`BoardPage.slug`), which only it knows.
 */
export const canonicalProjectHref = (href: string): string | null => {
  const url = new URL(href, "http://app.invalid")
  const [, scope, typed, ...rest] = url.pathname.split("/")
  if (scope !== "p" || typed === undefined || typed === "") return null
  const slug = readSlug(decodeURIComponent(typed))
  if (slug === null) return null
  const canonical = encodeURIComponent(slug)
  const path = rest.filter((segment, index) => segment !== "" || index < rest.length - 1)
  const tail = path.length === 0 ? "board" : path.join("/")
  const next = `/p/${canonical}/${tail}${url.search}${url.hash}`
  return canonical === typed && path.length > 0 ? null : next
}
