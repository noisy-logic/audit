/**
 * A message body: the server's sanitised document in a sandboxed frame loaded from its own route
 * (never `srcdoc` or HTML put into the page). The document's policy and the sandbox keep scripts
 * and forms off; the frame shares the app's origin only so the page can read the document's height,
 * show where a link goes, fold quoted text and darken it in dark mode. The interface draws the
 * frame and its controls; this prepares the loaded document and reports what the page shows.
 */
import { type MailtoLink, parseMailto } from "./format.ts"
import type { MailHost } from "./host.ts"

export const MIN_HEIGHT = 80
export const MAX_HEIGHT = 30_000
/** The height of a document that could not be read: it scrolls inside. */
export const UNREADABLE_HEIGHT = 600
export const SANDBOX = "allow-same-origin allow-popups allow-popups-to-escape-sandbox"

/** The frame's `src`: the message's sanitised document, with remote images when allowed. */
export const documentUrl = (host: MailHost, messageId: string, images: boolean): string =>
  host.apiUrl(`/messages/${messageId}/document${images ? "?images=allow" : ""}`)

/** Text mail in the app's typeface, and the document's margin left to the card around it. */
const BASE_CSS = "body{padding:4px 0!important}body>pre:only-child{font:inherit!important}"

/**
 * Dark mode for a mail document: colours inverted with hues kept and pictures turned back, on the
 * inverse of the surface behind the frame, so it ends up that colour. Mail is written for white
 * paper; this keeps it readable without guessing at its colours.
 */
const darkCss = (surface: string) =>
  `html{filter:invert(1) hue-rotate(180deg);background:${surface}!important}` +
  "body{background:transparent!important}" +
  'img,video,picture,svg,[style*="background-image"]{filter:invert(1) hue-rotate(180deg)}'

/** The colour the dark filter turns into the first opaque background behind `element`. */
const invertedSurface = (element: Element | null): string => {
  // Painted on a pixel, so any colour syntax (oklch tokens) reads as sRGB.
  const pixel = document.createElement("canvas").getContext("2d", { willReadFrequently: true })
  // Without an opaque background behind it, the surface is taken as black, as dark mode is.
  let surface: ReadonlyArray<number> = [0, 0, 0]
  for (let node = element; node !== null && pixel !== null; node = node.parentElement) {
    pixel.clearRect(0, 0, 1, 1)
    pixel.fillStyle = getComputedStyle(node).backgroundColor
    pixel.fillRect(0, 0, 1, 1)
    const [r = 0, g = 0, b = 0, alpha = 0] = pixel.getImageData(0, 0, 1, 1).data
    if (alpha === 0) continue
    surface = [r, g, b]
    break
  }
  return `#${surface.map((value) => (255 - value).toString(16).padStart(2, "0")).join("")}`
}

/**
 * Styles the document: the base rules, and the dark filter on the inverse of what is behind
 * `frame` when `dark` (dark mode, and the reader did not ask for the original colours).
 */
export const styleDocument = (doc: Document, frame: Element | null, dark: boolean): void => {
  doc.getElementById("audit-style")?.remove()
  const element = doc.createElement("style")
  element.id = "audit-style"
  element.textContent = dark ? BASE_CSS + darkCss(invertedSurface(frame)) : BASE_CSS
  doc.head.append(element)
}

/** Moves the trailing `>` lines of a text message (and the "wrote:" line before them) into a quote. */
export const markTextQuote = (doc: Document): void => {
  const pre = doc.body.children.length === 1 ? doc.body.querySelector(":scope > pre") : null
  if (pre === null || pre.querySelector(".mail-quote") !== null) return
  const lines = (pre.textContent ?? "").split("\n")
  let start = lines.length
  while (start > 0 && /^\s*(>.*)?$/.test(lines[start - 1]!)) start--
  if (!lines.slice(start).some((line) => line.startsWith(">"))) return
  if (start > 0 && /:\s*$/.test(lines[start - 1]!)) start--
  if (start === 0) return
  const quote = doc.createElement("span")
  quote.className = "mail-quote"
  quote.textContent = lines.slice(start).join("\n")
  pre.textContent = `${lines.slice(0, start).join("\n")}\n`
  pre.append(quote)
}

/** Top-level quotes: nested ones fold with their parent. */
export const quotesOf = (doc: Document): ReadonlyArray<HTMLElement> =>
  [...doc.querySelectorAll<HTMLElement>(".mail-quote")].filter(
    (element) => element.parentElement?.closest(".mail-quote") === null,
  )

/** Shows or folds the quoted text. */
export const showQuotes = (doc: Document, shown: boolean): void => {
  for (const quote of quotesOf(doc)) quote.hidden = !shown
}

const LOOKS_LIKE_URL = /^(?:https?:\/\/)?(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?:[/?#]\S*)?$/u

export interface LinkInfo {
  readonly href: string
  /** The link's text names a different site than the one it opens. */
  readonly misleading: boolean
}

export const linkInfo = (anchor: HTMLAnchorElement): LinkInfo => {
  const text = (anchor.textContent ?? "").trim()
  let misleading = false
  if (LOOKS_LIKE_URL.test(text) && /^https?:/i.test(anchor.href)) {
    try {
      const shown = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`).hostname
      misleading =
        shown.replace(/^www\./, "") !== new URL(anchor.href).hostname.replace(/^www\./, "")
    } catch {
      misleading = false
    }
  }
  return { href: anchor.href, misleading }
}

export interface DocumentWatch {
  /** The document's height, kept between `MIN_HEIGHT` and `MAX_HEIGHT`. */
  readonly onHeight: (height: number) => void
  /** The link under the pointer or focus, `null` when it leaves. */
  readonly onLink: (link: LinkInfo | null) => void
  /** A `mailto:` link opens the composer instead of another program. */
  readonly onMailto: (link: MailtoLink) => void
  /** How many top-level quotes the document has (folded unless `quotesShown`). */
  readonly onQuotes: (count: number) => void
  readonly quotesShown: boolean
  readonly dark: boolean
}

/**
 * Prepares a loaded document: marks and folds quoted text, styles it, follows its height and the
 * link under the pointer, sends `mailto:` links to the composer and lets the page's shortcuts work
 * while the message has focus. Returns the cleanup, or `null` when the document cannot be read (an
 * error page, or a browser that isolates it): the frame then keeps `UNREADABLE_HEIGHT`.
 */
export const watchDocument = (
  frame: HTMLIFrameElement,
  watch: DocumentWatch,
): (() => void) | null => {
  const doc = frame.contentDocument
  if (doc === null || doc.body === null) return null
  markTextQuote(doc)
  const found = quotesOf(doc)
  for (const quote of found) quote.hidden = !watch.quotesShown
  watch.onQuotes(found.length)
  styleDocument(doc, frame, watch.dark)
  const measure = () =>
    watch.onHeight(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(doc.body.scrollHeight))))
  const observer = new ResizeObserver(measure)
  observer.observe(doc.body)
  measure()
  const over = (event: Event) => {
    const anchor = (event.target as Element | null)?.closest?.("a[href]")
    watch.onLink(
      anchor === null || anchor === undefined ? null : linkInfo(anchor as HTMLAnchorElement),
    )
  }
  const out = () => watch.onLink(null)
  const click = (event: MouseEvent) => {
    const anchor = (event.target as Element | null)?.closest?.("a[href]") as
      | HTMLAnchorElement
      | null
      | undefined
    if (anchor?.protocol === "mailto:") {
      event.preventDefault()
      watch.onMailto(parseMailto(anchor.href))
    }
  }
  // Shortcuts pressed while the message has focus reach the page.
  const key = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const forwarded = new KeyboardEvent("keydown", {
      key: event.key,
      shiftKey: event.shiftKey,
      bubbles: true,
      cancelable: true,
    })
    if (!frame.dispatchEvent(forwarded)) event.preventDefault()
  }
  doc.addEventListener("mouseover", over)
  doc.addEventListener("focusin", over)
  doc.addEventListener("mouseout", out)
  doc.addEventListener("focusout", out)
  doc.addEventListener("click", click)
  doc.addEventListener("keydown", key)
  return () => {
    doc.removeEventListener("keydown", key)
    observer.disconnect()
    doc.removeEventListener("mouseover", over)
    doc.removeEventListener("focusin", over)
    doc.removeEventListener("mouseout", out)
    doc.removeEventListener("focusout", out)
    doc.removeEventListener("click", click)
  }
}
