/**
 * The canonical address for a `/p/<key>…` href, or `null` when it already is one. Project keys
 * are capital letters, so a key typed in any case (`/p/eng/t/1`) leads to the upper-case one;
 * the bare project address (`/p/ENG`) opens its board. The rest of the path, the query and the
 * hash are kept.
 */
export const canonicalProjectHref = (href: string): string | null => {
  const url = new URL(href, "http://app.invalid")
  const [, scope, key, ...rest] = url.pathname.split("/")
  if (scope !== "p" || key === undefined || key === "") return null
  const canonicalKey = encodeURIComponent(decodeURIComponent(key).toUpperCase())
  const path = rest.filter((segment, index) => segment !== "" || index < rest.length - 1)
  const tail = path.length === 0 ? "board" : path.join("/")
  const next = `/p/${canonicalKey}/${tail}${url.search}${url.hash}`
  return canonicalKey === key && path.length > 0 ? null : next
}
