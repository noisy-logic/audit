/**
 * A message body: the server's sanitised document in a sandboxed frame loaded from its own route
 * (never `srcdoc` or HTML put into the page). The document's policy and the sandbox keep scripts
 * and forms off; the frame shares the app's origin only so the page can read the document's height,
 * show where a link goes, fold quoted text and darken it in dark mode.
 */
import { useHost } from "@audit/component-sdk/web"
import { Button } from "@audit/ui/button.tsx"
import { Ellipsis, ExternalLink, TriangleAlert } from "lucide-react"
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { useT } from "./i18n.ts"

const MIN_HEIGHT = 80
const MAX_HEIGHT = 30_000
const SANDBOX = "allow-same-origin allow-popups allow-popups-to-escape-sandbox"

/**
 * Dark mode for a mail document: colours inverted with hues kept, pictures turned back, on the
 * app's dark surface. Mail is written for white paper; this keeps it readable without guessing.
 */
const DARK_CSS =
  "html{filter:invert(1) hue-rotate(180deg);background:#e4e4e4!important}" +
  "body{background:transparent!important}" +
  'img,video,picture,svg,[style*="background-image"]{filter:invert(1) hue-rotate(180deg)}'

const subscribeTheme = (listener: () => void) => {
  const observer = new MutationObserver(listener)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
  return () => observer.disconnect()
}

export const useDarkMode = (): boolean =>
  useSyncExternalStore(
    subscribeTheme,
    () => document.documentElement.classList.contains("dark"),
    () => false,
  )

/** Moves the trailing `>` lines of a text message (and the "wrote:" line before them) into a quote. */
const markTextQuote = (doc: Document) => {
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
const quotesOf = (doc: Document): ReadonlyArray<HTMLElement> =>
  [...doc.querySelectorAll<HTMLElement>(".mail-quote")].filter(
    (element) => element.parentElement?.closest(".mail-quote") === null,
  )

const LOOKS_LIKE_URL = /^(?:https?:\/\/)?(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?:[/?#]\S*)?$/u

interface LinkInfo {
  readonly href: string
  /** The link's text names a different site than the one it opens. */
  readonly misleading: boolean
}

const linkInfo = (anchor: HTMLAnchorElement): LinkInfo => {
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

export function MessageFrame({
  messageId,
  images,
  onMailto,
}: {
  readonly messageId: string
  readonly images: boolean
  /** A `mailto:` link opens the composer instead of another program. */
  readonly onMailto: (address: string) => void
}) {
  const host = useHost()
  const { t } = useT()
  const frame = useRef<HTMLIFrameElement>(null)
  const dark = useDarkMode()
  const [height, setHeight] = useState(MIN_HEIGHT * 3)
  const [ready, setReady] = useState(false)
  const [link, setLink] = useState<LinkInfo | null>(null)
  const [quotes, setQuotes] = useState(0)
  const [showQuotes, setShowQuotes] = useState(false)
  const [original, setOriginal] = useState(false)
  const cleanup = useRef<(() => void) | null>(null)
  const src = host.apiUrl(`/messages/${messageId}/document${images ? "?images=allow" : ""}`)

  const style = useCallback(
    (doc: Document) => {
      doc.getElementById("audit-dark")?.remove()
      if (dark && !original) {
        const element = doc.createElement("style")
        element.id = "audit-dark"
        element.textContent = DARK_CSS
        doc.head.append(element)
      }
    },
    [dark, original],
  )

  const onLoad = () => {
    cleanup.current?.()
    cleanup.current = null
    const doc = frame.current?.contentDocument ?? null
    if (doc === null || doc.body === null) {
      // The document could not be read (an error page, or a browser that isolates it): it keeps
      // a fixed height and scrolls inside.
      setHeight(600)
      setReady(true)
      return
    }
    markTextQuote(doc)
    const found = quotesOf(doc)
    for (const quote of found) quote.hidden = !showQuotes
    setQuotes(found.length)
    style(doc)
    const measure = () =>
      setHeight(
        Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(doc.documentElement.scrollHeight))),
      )
    const observer = new ResizeObserver(measure)
    observer.observe(doc.body)
    measure()
    const over = (event: Event) => {
      const anchor = (event.target as Element | null)?.closest?.("a[href]")
      setLink(
        anchor === null || anchor === undefined ? null : linkInfo(anchor as HTMLAnchorElement),
      )
    }
    const out = () => setLink(null)
    const click = (event: MouseEvent) => {
      const anchor = (event.target as Element | null)?.closest?.("a[href]") as
        | HTMLAnchorElement
        | null
        | undefined
      if (anchor?.protocol === "mailto:") {
        event.preventDefault()
        onMailto(decodeURIComponent(anchor.pathname))
      }
    }
    doc.addEventListener("mouseover", over)
    doc.addEventListener("focusin", over)
    doc.addEventListener("mouseout", out)
    doc.addEventListener("focusout", out)
    doc.addEventListener("click", click)
    // Shortcuts pressed while the message has focus reach the page.
    const key = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const forwarded = new KeyboardEvent("keydown", {
        key: event.key,
        shiftKey: event.shiftKey,
        bubbles: true,
        cancelable: true,
      })
      if (!(frame.current?.dispatchEvent(forwarded) ?? true)) event.preventDefault()
    }
    doc.addEventListener("keydown", key)
    cleanup.current = () => {
      doc.removeEventListener("keydown", key)
      observer.disconnect()
      doc.removeEventListener("mouseover", over)
      doc.removeEventListener("focusin", over)
      doc.removeEventListener("mouseout", out)
      doc.removeEventListener("focusout", out)
      doc.removeEventListener("click", click)
    }
    setReady(true)
  }

  useEffect(() => () => cleanup.current?.(), [])

  useEffect(() => {
    const doc = frame.current?.contentDocument
    if (doc?.body == null) return
    style(doc)
  }, [style])

  useEffect(() => {
    const doc = frame.current?.contentDocument
    if (doc?.body == null) return
    for (const quote of quotesOf(doc)) quote.hidden = !showQuotes
  }, [showQuotes])

  return (
    <div className="x:relative x:flex x:flex-col x:gap-2">
      <iframe
        ref={frame}
        key={src}
        src={src}
        title={t("messageBody")}
        sandbox={SANDBOX}
        referrerPolicy="no-referrer"
        onLoad={onLoad}
        style={{ height }}
        className={`x:block x:w-full x:rounded-md x:border-0 x:transition-opacity x:motion-reduce:transition-none ${ready ? "x:opacity-100" : "x:opacity-0"}`}
      />
      <div className="x:flex x:flex-wrap x:items-center x:gap-2">
        {quotes > 0 && (
          <Button
            variant="secondary"
            size="xs"
            aria-expanded={showQuotes}
            onClick={() => setShowQuotes((value) => !value)}
          >
            <Ellipsis aria-hidden="true" />
            {showQuotes ? t("hideQuoted") : t("showQuoted")}
          </Button>
        )}
        {dark && (
          <Button
            variant="ghost"
            size="xs"
            aria-pressed={original}
            onClick={() => setOriginal((value) => !value)}
          >
            {t("originalColours")}
          </Button>
        )}
      </div>
      {link !== null && (
        <p
          className={`x:pointer-events-none x:sticky x:bottom-2 x:m-0 x:flex x:max-w-full x:items-center x:gap-1.5 x:self-start x:rounded-md x:px-2 x:py-1 x:text-xs x:shadow-popup ${link.misleading ? "x:bg-danger x:text-danger-fg" : "x:bg-contrast x:text-contrast-fg"}`}
        >
          {link.misleading ? (
            <TriangleAlert aria-hidden="true" className="x:size-3.5 x:shrink-0" />
          ) : (
            <ExternalLink aria-hidden="true" className="x:size-3.5 x:shrink-0" />
          )}
          <span className="x:min-w-0 x:truncate">
            {link.misleading ? t("linkMisleading", { href: link.href }) : link.href}
          </span>
        </p>
      )}
    </div>
  )
}
