/**
 * Mail HTML, made safe on the server. sanitize-html keeps a strict allow list of plain HTML
 * elements (no scripts, forms, embedded documents, SVG or MathML), attributes and inline styles;
 * `<style>` blocks go through the CSS sanitiser; `cid:` images map to the component's own route
 * and remote images are either replaced (and counted) or routed through the image proxy.
 *
 * The result is then parsed again with parse5, the HTML parser browsers follow, and checked
 * against the same allow list: if parsing the output yields anything the sanitiser would not have
 * produced (a parser differential, the root of mutation XSS), the message is shown as text instead.
 * Nothing changes the HTML after this point; `mailDocument` only puts it into a document.
 */
import { parseDocument } from "htmlparser2"
import { parse, type DefaultTreeAdapterMap } from "parse5"
import sanitizeHtml from "sanitize-html"
import { sanitizeStyleSheet, styleAttributeRules } from "./css.ts"

const TAGS = [
  "a",
  "abbr",
  "address",
  "article",
  "aside",
  "b",
  "bdi",
  "bdo",
  "big",
  "blockquote",
  "br",
  "caption",
  "center",
  "cite",
  "code",
  "col",
  "colgroup",
  "dd",
  "del",
  "dfn",
  "div",
  "dl",
  "dt",
  "em",
  "figcaption",
  "figure",
  "font",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "i",
  "img",
  "ins",
  "kbd",
  "li",
  "main",
  "mark",
  "nav",
  "ol",
  "p",
  "pre",
  "q",
  "s",
  "samp",
  "section",
  "small",
  "span",
  "strike",
  "strong",
  "sub",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "time",
  "tr",
  "tt",
  "u",
  "ul",
  "var",
  "wbr",
]

/** Elements whose content is dropped with them rather than kept as text. */
const DROPPED_WITH_CONTENT = [
  "script",
  "style",
  "textarea",
  "option",
  "title",
  "noscript",
  "noembed",
  "noframes",
  "template",
  "xmp",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "svg",
  "math",
  "head",
  "select",
  "button",
  "plaintext",
]

const COMMON_ATTRIBUTES = [
  "style",
  "class",
  "dir",
  "lang",
  "title",
  "align",
  "valign",
  "width",
  "height",
]

const ATTRIBUTES: Record<string, Array<string>> = {
  "*": COMMON_ATTRIBUTES,
  // No `id` or `name` anywhere: nothing in a message can clobber names the page might read.
  a: ["href", "target", "rel"],
  img: ["src", "alt", "border", "hspace", "vspace"],
  font: ["color", "face", "size"],
  table: ["border", "cellpadding", "cellspacing", "bgcolor", "summary", "frame", "rules"],
  tr: ["bgcolor"],
  td: ["bgcolor", "colspan", "rowspan", "nowrap", "abbr", "scope", "headers"],
  th: ["bgcolor", "colspan", "rowspan", "nowrap", "abbr", "scope", "headers"],
  col: ["span"],
  colgroup: ["span"],
  ol: ["start", "type", "reversed"],
  ul: ["type"],
  li: ["value", "type"],
  time: ["datetime"],
  hr: ["size", "noshade", "color"],
  blockquote: ["type"],
}

const LINK_SCHEMES = ["http", "https", "mailto"]

/** The class the sanitiser gives quoted text, so the page can fold it; senders cannot set it. */
export const QUOTE_CLASS = "mail-quote"

/** Containers mail programs put quoted text in. */
const isQuote = (tagName: string, attribs: Record<string, string>, classes: Array<string>) =>
  (tagName === "blockquote" && attribs["type"]?.toLowerCase() === "cite") ||
  ((tagName === "div" || tagName === "blockquote") &&
    (classes.includes("gmail_quote") ||
      classes.includes("yahoo_quoted") ||
      attribs["id"] === "divRplyFwdMsg"))

/** Raster `data:` images, the only inline image URLs kept as they are. */
const DATA_IMAGE = /^data:image\/(png|gif|jpeg|webp|avif);base64,[a-z0-9+/=\s]+$/i

const REMOTE = /^https?:\/\//i

export interface ImageRewrite {
  /** URL of an inline part by its Content-ID, or null when the message has no such image. */
  readonly cid: (contentId: string) => string | null
  /** URL a remote image is loaded from when remote images are allowed; null keeps it blocked. */
  readonly remote: (url: string) => string | null
}

export interface SanitizedMail {
  /** Safe HTML for the inside of `<body>`. */
  readonly body: string
  /** Safe CSS from the message's `<style>` blocks. */
  readonly css: string
  /** Remote images in the message, whether blocked or routed through the proxy. */
  readonly remoteImages: number
  /** Remote images left out because they were not allowed. */
  readonly blockedImages: number
  /** The sanitised HTML did not survive the second parse, so the body is the text alone. */
  readonly textFallback: boolean
}

interface DomNode {
  readonly type: string
  readonly name?: string
  readonly data?: string
  readonly children?: ReadonlyArray<DomNode>
}

/** The text of the message's `<style>` elements, walked without recursion (input nests freely). */
const styleBlocks = (html: string): string => {
  const parts: Array<string> = []
  const pending: Array<DomNode> = [parseDocument(html) as unknown as DomNode]
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (node.type === "style") {
      for (const child of node.children ?? []) {
        if (child.type === "text" && child.data !== undefined) parts.push(child.data)
      }
      continue
    }
    // CSS inside foreign or inert content is not a style sheet of the message.
    if (node.name === "svg" || node.name === "math" || node.name === "template") continue
    for (const child of (node.children ?? []).toReversed()) pending.push(child)
  }
  return sanitizeStyleSheet(parts.join("\n"))
}

/** A `cid:` reference without its scheme, brackets and percent-encoding; null when malformed. */
const contentIdOf = (source: string): string | null => {
  try {
    return decodeURIComponent(source.slice(4)).replace(/^<|>$/g, "")
  } catch {
    return null
  }
}

type Element = DefaultTreeAdapterMap["element"]
type ParentNode = DefaultTreeAdapterMap["parentNode"]

const ALLOWED_ATTRIBUTE_SET = new Set(
  Object.entries(ATTRIBUTES).flatMap(([tag, names]) => names.map((name) => `${tag} ${name}`)),
)
const ALLOWED_TAG_SET = new Set(TAGS)

/**
 * Why a browser parsing `body` in a document would build something the sanitiser does not allow;
 * null when it builds only allowed elements and attributes with safe URLs.
 */
export const parserDifferential = (fragment: string, imageOrigin: string): string | null => {
  const document = parse(`<!doctype html><html><head></head><body>${fragment}</body></html>`, {
    scriptingEnabled: false,
  })
  const check = (element: Element): string | null => {
    if (element.namespaceURI !== "http://www.w3.org/1999/xhtml")
      return `namespace ${element.tagName}`
    if (!ALLOWED_TAG_SET.has(element.tagName)) return `element ${element.tagName}`
    for (const { name, value } of element.attrs) {
      if (
        !ALLOWED_ATTRIBUTE_SET.has(`* ${name}`) &&
        !ALLOWED_ATTRIBUTE_SET.has(`${element.tagName} ${name}`)
      ) {
        return `attribute ${element.tagName} ${name}`
      }
      if (name === "href" && !/^(https?:|mailto:)/i.test(value.trim())) return `href ${value}`
      if (name === "src" && !value.startsWith(imageOrigin) && !DATA_IMAGE.test(value)) {
        return `src ${value}`
      }
      if (
        name === "style" &&
        /url\s*\(|expression|\\|position\s*:\s*(fixed|absolute|sticky)/i.test(value)
      ) {
        return `style ${value}`
      }
    }
    return null
  }
  const walk = (root: ParentNode): string | null => {
    const pending: Array<ParentNode> = [root]
    for (let parent = pending.pop(); parent !== undefined; parent = pending.pop()) {
      for (const node of parent.childNodes) {
        if (!("tagName" in node)) continue
        const problem = check(node)
        if (problem !== null) return problem
        pending.push(node)
      }
    }
    return null
  }
  const html = document.childNodes.find((node) => "tagName" in node && node.tagName === "html")
  const body = html !== undefined && "childNodes" in html ? html.childNodes.at(-1) : undefined
  if (body === undefined || !("tagName" in body) || body.tagName !== "body") return "no body"
  return walk(body)
}

/**
 * Sanitises mail HTML. `imageOrigin` is the prefix every image URL the rewrite returns starts
 * with; the second parse refuses any other image source.
 */
export const sanitizeMailHtml = (
  html: string,
  images: ImageRewrite,
  imageOrigin: string,
): SanitizedMail => {
  let remoteImages = 0
  let blockedImages = 0
  const body = sanitizeHtml(html, {
    allowedTags: TAGS,
    allowedAttributes: ATTRIBUTES,
    allowedSchemes: LINK_SCHEMES,
    allowedSchemesByTag: { img: ["http", "https", "data"] },
    allowedSchemesAppliedToAttributes: ["href", "src"],
    allowProtocolRelative: false,
    allowedStyles: { "*": styleAttributeRules() },
    parseStyleAttributes: true,
    disallowedTagsMode: "discard",
    nonTextTags: DROPPED_WITH_CONTENT,
    allowVulnerableTags: false,
    enforceHtmlBoundary: false,
    nestingLimit: 100,
    transformTags: {
      // Runs after the tag's own transform, on every element.
      "*": (tagName, attribs) => {
        const { class: given, ...rest } = attribs
        const classes = (given ?? "").split(/\s+/).filter((name) => name !== "")
        const kept = classes.filter((name) => name !== QUOTE_CLASS)
        if (isQuote(tagName, attribs, classes)) kept.push(QUOTE_CLASS)
        return { tagName, attribs: kept.length === 0 ? rest : { ...rest, class: kept.join(" ") } }
      },
      a: (tagName, attribs) => {
        const kept = { ...attribs }
        delete kept["target"]
        delete kept["rel"]
        if (kept["href"] !== undefined) {
          kept["target"] = "_blank"
          kept["rel"] = "noopener noreferrer"
        }
        return { tagName, attribs: kept }
      },
      img: (tagName, attribs) => {
        const { src, ...rest } = attribs
        const source = (src ?? "").trim()
        if (/^cid:/i.test(source)) {
          const contentId = contentIdOf(source)
          const url = contentId === null ? null : images.cid(contentId)
          return { tagName, attribs: url === null ? rest : { ...rest, src: url } }
        }
        if (REMOTE.test(source) || source.startsWith("//")) {
          remoteImages++
          const url = images.remote(source.startsWith("//") ? `https:${source}` : source)
          if (url === null) blockedImages++
          return { tagName, attribs: url === null ? rest : { ...rest, src: url } }
        }
        return { tagName, attribs: DATA_IMAGE.test(source) ? { ...rest, src: source } : rest }
      },
    },
  })
  const css = styleBlocks(html)
  if (parserDifferential(body, imageOrigin) !== null) {
    const text = sanitizeHtml(html, {
      allowedTags: [],
      allowedAttributes: {},
      nonTextTags: DROPPED_WITH_CONTENT,
    })
    return {
      body: `<pre style="white-space: pre-wrap">${text}</pre>`,
      css: "",
      remoteImages,
      blockedImages,
      textFallback: true,
    }
  }
  return { body, css, remoteImages, blockedImages, textFallback: false }
}

/** The app's typeface and size (the page lends the font, see `web/frame.ts`), black on white. */
const BASE_CSS =
  "html{color-scheme:light}body{margin:0;padding:16px;font:14px/1.5 'Inter Variable',ui-sans-serif,system-ui,sans-serif;" +
  "color:#1f2328;background:#fff;overflow-wrap:anywhere}img{max-width:100%;height:auto}" +
  "pre{white-space:pre-wrap}blockquote{margin:0 0 0 8px;padding-left:8px;border-left:2px solid #d0d7de}"

/** The policy of a message document: images from `imageSource` and `data:`, inline styles, nothing else. */
export const documentPolicy = (imageSource: string): string =>
  [
    "default-src 'none'",
    "script-src 'none'",
    "object-src 'none'",
    `img-src ${imageSource} data:`,
    "style-src 'unsafe-inline'",
    "font-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ")

/**
 * The full document for an `<iframe sandbox>`: its own Content-Security-Policy allows images only
 * from `imageSource` (the component's routes) and `data:`, inline styles, and nothing else.
 */
export const mailDocument = (mail: SanitizedMail, imageSource: string): string => {
  const csp = documentPolicy(imageSource)
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${csp.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}">` +
    '<meta name="referrer" content="no-referrer">' +
    `<style>${BASE_CSS}</style>` +
    (mail.css === "" ? "" : `<style>${mail.css}</style>`) +
    `</head><body>${mail.body}</body></html>`
  )
}

/** A text body as a document, for messages without HTML. */
export const textDocument = (text: string, imageSource: string): string =>
  mailDocument(
    {
      body: `<pre>${text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</pre>`,
      css: "",
      remoteImages: 0,
      blockedImages: 0,
      textFallback: false,
    },
    imageSource,
  )
