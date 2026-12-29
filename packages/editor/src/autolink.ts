/**
 * Web addresses written bare in text (`https://example.com/a`, `www.example.com`), found as
 * GitHub's Markdown finds them (GFM's extended autolinks): one starts a text or follows a space or
 * `*`, `_`, `~`, `(`; its domain has a period and no `_` in its last two parts; it ends before a
 * space or `<`, without the punctuation that ends a sentence, a `)` it did not open, or an
 * entity (`&amp;`). The text is not changed: readers and the editor draw the links over it.
 */

/** An address in a text, `[from, to)`, and where it leads (`www.` gets `http://`). */
export interface BareLink {
  readonly from: number
  readonly to: number
  readonly href: string
}

const CANDIDATE = /(?<=^|[\s*_~(])(?:https?:\/\/|www\.)[^\s<]*/giu
/** What ends a sentence or an emphasis, left out at an address's end. */
const TRAILING = "?!.,:*_~"
const ENTITY = /&[A-Za-z0-9]+;$/u
const DOMAIN = /^[A-Za-z0-9_.-]+/u

/** The address without what GFM leaves out at its end. */
const trimEnd = (address: string): string => {
  let text = address
  for (;;) {
    const last = text.at(-1)
    if (last === undefined) return text
    if (TRAILING.includes(last)) {
      text = text.slice(0, -1)
      continue
    }
    if (last === ")") {
      let open = 0
      let close = 0
      for (const char of text) {
        if (char === "(") open++
        else if (char === ")") close++
      }
      if (close > open) {
        text = text.slice(0, -1)
        continue
      }
    }
    if (last === ";") {
      const entity = ENTITY.exec(text)
      if (entity !== null) {
        text = text.slice(0, entity.index)
        continue
      }
    }
    return text
  }
}

/** A domain of parts split by periods: at least two, none empty, the last two without `_`. */
const validDomain = (domain: string): boolean => {
  const parts = domain.split(".")
  return (
    parts.length >= 2 &&
    parts.every((part) => part !== "") &&
    parts.slice(-2).every((part) => !part.includes("_"))
  )
}

/** The bare web addresses of `text`, in order. */
export const bareLinks = (text: string): ReadonlyArray<BareLink> => {
  const found: BareLink[] = []
  for (const match of text.matchAll(CANDIDATE)) {
    const address = trimEnd(match[0])
    const www = /^www\./iu.test(address)
    const rest = www ? address : address.replace(/^https?:\/\//iu, "")
    const domain = DOMAIN.exec(rest)?.[0] ?? ""
    if (!validDomain(domain)) continue
    found.push({
      from: match.index,
      to: match.index + address.length,
      href: www ? `http://${address}` : address,
    })
  }
  return found
}
