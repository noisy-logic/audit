/**
 * Reading messages: bodies with postal-mime, headers for threading, the attachment list from the
 * IMAP body structure (whose part numbers are what attachments are later streamed by).
 */
import type { MessageStructureObject } from "imapflow"
import PostalMime from "postal-mime"
import sanitizeHtml from "sanitize-html"

/** `<id@host>` tokens of a References or In-Reply-To value, without the brackets. */
export const messageIds = (value: string | undefined | null): Array<string> =>
  [...(value ?? "").matchAll(/<([^<>\s]{1,500})>/g)]
    .map((match) => match[1] ?? "")
    .filter((id) => id !== "")

/** One header's value from a raw header block, unfolded; null when absent. */
export const headerValue = (headers: string, name: string): string | null => {
  const unfolded = headers.replace(/\r?\n[ \t]+/g, " ")
  const prefix = `${name.toLowerCase()}:`
  const line = unfolded.split(/\r?\n/).find((entry) => entry.toLowerCase().startsWith(prefix))
  return line === undefined ? null : line.slice(prefix.length).trim()
}

const REPLY_PREFIX =
  /^\s*((re|fw|fwd|aw|wg|sv|vs|antw|tr|rif|r|res|enc|odp|ynt)(\[\d+\])?\s*:\s*)+/i

/** Whether a subject starts with a reply or forward prefix in a common language. */
export const isReplySubject = (subject: string): boolean => REPLY_PREFIX.test(subject)

/** The subject without reply and forward prefixes, lowercased, whitespace collapsed. */
export const baseSubject = (subject: string): string =>
  subject.replace(REPLY_PREFIX, "").replace(/\s+/g, " ").trim().toLowerCase().slice(0, 500)

/** A short preview: quoted lines and signatures dropped, whitespace collapsed. */
export const snippetOf = (text: string): string => {
  const lines: Array<string> = []
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "-- ") break
    if (line.trimStart().startsWith(">")) continue
    lines.push(line)
  }
  return lines.join(" ").replace(/\s+/g, " ").trim().slice(0, 240)
}

/** Text of an HTML body, for previews and search. */
export const htmlText = (html: string): string =>
  sanitizeHtml(html.replace(/<(br|\/p|\/div|\/tr|\/li|\/h\d)\b[^<>]*>/gi, "$&\n"), {
    allowedTags: [],
    allowedAttributes: {},
    nonTextTags: ["script", "style", "title", "head", "noscript", "template", "svg", "math"],
  })
    .replaceAll("&nbsp;", " ")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')

export interface ParsedBody {
  readonly text: string
  readonly html: string | null
}

/** Text and HTML of a raw message, each cut to `maxChars`. */
export const parseBody = async (source: Uint8Array, maxChars: number): Promise<ParsedBody> => {
  const email = await PostalMime.parse(source, {
    attachmentEncoding: "arraybuffer",
    maxPartCount: 500,
  })
  const html =
    email.html === undefined || email.html.trim() === "" ? null : email.html.slice(0, maxChars)
  const text = (email.text ?? (html === null ? "" : htmlText(html))).slice(0, maxChars)
  return { text, html }
}

export interface AttachmentPart {
  readonly part: string
  readonly filename: string
  readonly mimeType: string
  readonly size: number
  readonly contentId: string | null
  readonly inline: boolean
}

/** Approximate decoded size of a part from its encoded size. */
const decodedSize = (node: MessageStructureObject): number => {
  const size = node.size ?? 0
  return node.encoding?.toLowerCase() === "base64" ? Math.floor((size * 3) / 4) : size
}

/** Every part a person would see as a file or an inline image, by IMAP part number. */
export const attachmentParts = (
  structure: MessageStructureObject | undefined,
): Array<AttachmentPart> => {
  const found: Array<AttachmentPart> = []
  const visit = (node: MessageStructureObject, inAlternative: boolean): void => {
    const type = node.type.toLowerCase()
    if (type.startsWith("multipart/")) {
      for (const child of node.childNodes ?? []) visit(child, type === "multipart/alternative")
      return
    }
    const disposition = node.disposition?.toLowerCase()
    const filename =
      node.dispositionParameters?.["filename"] ??
      node.parameters?.["name"] ??
      (type === "message/rfc822" ? "message.eml" : "")
    const isBodyText =
      (type === "text/plain" || type === "text/html") &&
      disposition !== "attachment" &&
      filename === ""
    if (isBodyText || inAlternative) return
    const contentId = node.id === undefined ? null : node.id.replace(/^<|>$/g, "").slice(0, 500)
    found.push({
      // A single-part message's only part is `1` (`TEXT` of the message).
      part: node.part ?? "1",
      filename: filename.replace(/[\r\n"\\/]/g, "_").slice(0, 255),
      mimeType: /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : "application/octet-stream",
      size: decodedSize(node),
      contentId,
      inline: disposition !== "attachment" && contentId !== null && type.startsWith("image/"),
    })
  }
  if (structure !== undefined) visit(structure, false)
  return found.slice(0, 200)
}
